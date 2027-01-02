import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Source } from "graphql";
import { defineContract, publishContract } from "../src/consumer";

const INVALID_OPERATION_PATTERN = /Invalid GraphQL operation/;
const MISSING_CONSUMER_PATTERN = /consumer name is required/;
const MISSING_OPERATIONS_PATTERN = /at least one operation is required/;
const MISSING_PROVIDER_PATTERN = /provider name is required/;
const OPERATION_STRING_PATTERN = /operation must be a string/;

describe("defineContract", () => {
  it("returns correct shape with valid inputs", () => {
    const contract = defineContract({
      consumer: "web-app",
      operations: ["query GetUser { user { id email } }"],
      provider: "user-service",
    });

    assert.equal(contract.consumer, "web-app");
    assert.equal(contract.provider, "user-service");
    assert.deepEqual(contract.operations, [
      "query GetUser { user { id email } }",
    ]);
    assert.ok(contract.createdAt);
    assert.ok(new Date(contract.createdAt).getTime() > 0);
  });

  it("accepts multiple operations", () => {
    const contract = defineContract({
      consumer: "mobile-app",
      operations: [
        "query GetUser { user { id email } }",
        "query GetUsers { users { id name } }",
      ],
      provider: "user-service",
    });

    assert.equal(contract.operations.length, 2);
  });

  it("throws on invalid GraphQL syntax", () => {
    assert.throws(
      () =>
        defineContract({
          consumer: "web-app",
          operations: ["this is not graphql {{{"],
          provider: "user-service",
        }),
      INVALID_OPERATION_PATTERN
    );
  });

  it("throws when consumer is empty", () => {
    assert.throws(
      () =>
        defineContract({
          consumer: "",
          operations: ["query GetUser { user { id } }"],
          provider: "user-service",
        }),
      MISSING_CONSUMER_PATTERN
    );
  });

  it("throws when operations is empty", () => {
    assert.throws(
      () =>
        defineContract({
          consumer: "web-app",
          operations: [],
          provider: "user-service",
        }),
      MISSING_OPERATIONS_PATTERN
    );
  });

  it("rejects whitespace-only consumer and provider names", () => {
    const input = {
      consumer: "app",
      operations: ["query { user { id } }"],
      provider: "api",
    };
    assert.throws(
      () => defineContract({ ...input, consumer: " \t" }),
      MISSING_CONSUMER_PATTERN
    );
    assert.throws(
      () => defineContract({ ...input, provider: " \n" }),
      MISSING_PROVIDER_PATTERN
    );
  });

  it("rejects a GraphQL Source because contract operations must serialize as strings", () => {
    assert.throws(
      () =>
        Reflect.apply(defineContract, undefined, [
          {
            consumer: "app",
            operations: [new Source("query { user { id } }")],
            provider: "api",
          },
        ]),
      OPERATION_STRING_PATTERN
    );
  });
});

describe("publishContract", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), `graphql-contract-test-${Date.now()}`);
    await mkdir(tmpDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { force: true, recursive: true });
  });

  it("writes valid JSON file", async () => {
    const contract = defineContract({
      consumer: "web-app",
      operations: ["query GetUser { user { id email } }"],
      provider: "user-service",
    });

    const outputPath = join(tmpDir, "contracts", "web-app.json");
    await publishContract(contract, { outputPath });

    const raw = await readFile(outputPath, "utf-8");
    const parsed = JSON.parse(raw);

    assert.equal(parsed.consumer, "web-app");
    assert.equal(parsed.provider, "user-service");
    assert.deepEqual(parsed.operations, [
      "query GetUser { user { id email } }",
    ]);
    assert.ok(parsed.createdAt);
  });
});

it("snapshots validated operation arrays instead of retaining caller state", () => {
  const operations = ["query { user { id } }"];
  const contract = defineContract({
    consumer: "app",
    operations,
    provider: "api",
  });
  operations[0] = "not GraphQL";
  operations.push("query { removed }");
  assert.deepEqual(contract.operations, ["query { user { id } }"]);
});

it("rejects documents without executable operations or containing SDL", () => {
  for (const operation of [
    "type Query { value: Int }",
    "fragment Fields on User { id }",
    "query { __typename } type Extra { id: ID }",
  ]) {
    assert.throws(
      () =>
        defineContract({
          consumer: "app",
          operations: [operation],
          provider: "api",
        }),
      INVALID_OPERATION_PATTERN
    );
  }
  assert.doesNotThrow(() =>
    defineContract({
      consumer: "app",
      operations: [
        "query { user { ...Fields } } fragment Fields on User { id }",
      ],
      provider: "api",
    })
  );
});
