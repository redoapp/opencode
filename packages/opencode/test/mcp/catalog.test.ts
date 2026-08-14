import { describe, expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { McpCatalog } from "@/mcp/catalog"
import { Effect } from "effect"

const options = { toolCallId: "call_mcp", abortSignal: new AbortController().signal } as any

function clientReturning(result: unknown, onCall?: (input: unknown) => void) {
  return {
    callTool: async (input: unknown) => {
      onCall?.(input)
      return result
    },
  } as unknown as Client
}

function mcpTool() {
  return {
    name: "screenshot",
    description: "Take a screenshot",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  } as any
}

describe("McpCatalog.convertTool", () => {
  test("preserves content when structuredContent is also present", async () => {
    const content = [{ type: "image" as const, mimeType: "image/png", data: "AAAA" }]
    const structuredContent = { image: { mimeType: "image/png", data: "AAAA" } }
    const converted = McpCatalog.convertTool(mcpTool(), clientReturning({ content, structuredContent }))

    const output = await converted.execute?.({}, options)

    expect(output).toMatchObject({ content, structuredContent })
  })

  test("falls back to structuredContent only when content is absent", async () => {
    const structuredContent = { results: [{ title: "one" }] }
    const converted = McpCatalog.convertTool(mcpTool(), clientReturning({ content: [], structuredContent }))

    const output = await converted.execute?.({}, options)

    expect(output).toMatchObject({
      structuredContent,
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    })
  })

  test("forwards the durable tool call id as MCP metadata", async () => {
    let request: unknown
    const converted = McpCatalog.convertTool(
      mcpTool(),
      clientReturning({ content: [] }, (input) => {
        request = input
      }),
    )

    await converted.execute?.({}, options)

    expect(request).toMatchObject({
      _meta: { [McpCatalog.TOOL_CALL_ID_META_KEY]: "call_mcp" },
    })
  })
})

test("durable tool call ids are canonical and scoped to the OpenCode turn", () => {
  const first = McpCatalog.durableToolCallId("session-1", "message-1", "call-1", { b: 2, a: 1 })
  const reordered = McpCatalog.durableToolCallId("session-1", "message-1", "call-1", { a: 1, b: 2 })
  const anotherMessage = McpCatalog.durableToolCallId("session-1", "message-2", "call-1", { a: 1, b: 2 })

  expect(reordered).toBe(first)
  expect(anotherMessage).not.toBe(first)
})

test("durable tool call ids match JSON wire semantics", () => {
  expect(McpCatalog.durableToolCallId({ optional: undefined })).toBe(McpCatalog.durableToolCallId({}))
  expect(McpCatalog.durableToolCallId({ optional: null })).not.toBe(McpCatalog.durableToolCallId({}))
  expect(McpCatalog.durableToolCallId([undefined])).toBe(McpCatalog.durableToolCallId([null]))
  expect(McpCatalog.durableToolCallId({ nested: { é: 1, z: 2 }, list: [{ b: 2, a: 1 }] })).toBe(
    McpCatalog.durableToolCallId({ list: [{ a: 1, b: 2 }], nested: { z: 2, é: 1 } }),
  )
})

test("preserves output schema validation across paginated tool discovery", async () => {
  const server = new Server({ name: "pagination", version: "1.0.0" }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, ({ params }) =>
    Promise.resolve(
      params?.cursor === "page-2"
        ? {
            tools: [
              {
                name: "second",
                inputSchema: { type: "object" },
                outputSchema: {
                  type: "object",
                  properties: { value: { type: "number" } },
                  required: ["value"],
                },
              },
            ],
          }
        : {
            tools: [
              {
                name: "first",
                inputSchema: { type: "object" },
                outputSchema: {
                  type: "object",
                  properties: { value: { type: "string" } },
                  required: ["value"],
                },
              },
            ],
            nextCursor: "page-2",
          },
    ),
  )
  server.setRequestHandler(CallToolRequestSchema, ({ params }) =>
    Promise.resolve({
      content: [],
      structuredContent: { value: params.name === "first" ? 42 : 1 },
    }),
  )

  const client = new Client({ name: "pagination-test", version: "1.0.0" })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)])

  try {
    const tools = await Effect.runPromise(McpCatalog.defs(client))
    expect(tools?.map((tool) => tool.name)).toEqual(["first", "second"])
    await expect(client.callTool({ name: "first", arguments: {} })).rejects.toThrow(
      "Structured content does not match the tool's output schema",
    )
  } finally {
    await Promise.all([client.close(), server.close()])
  }
})
