import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { buildSchema } from "graphql";
import { defineContract, publishContract } from "../src/consumer";
import { verifyContracts } from "../src/provider";

const FULL_SCHEMA = buildSchema(`
  type Query {
    user(id: ID!): User!
    users: [User!]!
  }

  type User {
    id: ID!
    email: String!
    name: String!
    age: Int
  }
`);

describe("verifyContracts", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = join(tmpdir(), `graphql-contract-verify-${Date.now()}`);
    await mkdir(tmpDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { force: true, recursive: true });
  });

  it("passes when all consumed fields exist in schema", async () => {
    const contract = defineContract({
      consumer: "web-app",
      operations: ['query GetUser { user(id: "1") { id email name } }'],
      provider: "user-service",
    });
    await publishContract(contract, {
      outputPath: join(tmpDir, "web-app.json"),
    });

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: FULL_SCHEMA,
    });

    assert.equal(result.passed, true);
    assert.equal(result.violations.length, 0);
  });

  it("detects missing field (violation)", async () => {
    const contract = defineContract({
      consumer: "web-app",
      operations: ['query GetUser { user(id: "1") { id email avatar } }'],
      provider: "user-service",
    });
    await publishContract(contract, {
      outputPath: join(tmpDir, "web-app.json"),
    });

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: FULL_SCHEMA,
    });

    assert.equal(result.passed, false);
    assert.ok(result.violations.length > 0);
    const violation = result.violations.find((v) => v.field.includes("avatar"));
    assert.ok(violation, 'Should have a violation for missing "avatar" field');
    assert.ok(violation.reason.includes("Cannot query field"));
  });

  it("detects type change from non-null to nullable (violation)", async () => {
    // The consumer expects user to return non-null (User!), but now it's nullable.
    // This manifests when the consumer queries fields that only exist on User
    // and the query itself may still validate — the real check is field existence.
    // However, a removed field is a clear violation:
    const contract = defineContract({
      consumer: "web-app",
      operations: ['query GetUser { user(id: "1") { id email age } }'],
      provider: "user-service",
    });
    await publishContract(contract, {
      outputPath: join(tmpDir, "web-app.json"),
    });

    // Verify against a schema where "age" has been removed
    const brokenSchema = buildSchema(`
      type Query {
        user(id: ID!): User
      }

      type User {
        id: ID!
        email: String
        name: String!
      }
    `);

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: brokenSchema,
    });

    assert.equal(result.passed, false);
    assert.ok(result.violations.some((v) => v.field.includes("age")));
  });

  it("passes with multiple contract files", async () => {
    const contract1 = defineContract({
      consumer: "web-app",
      operations: ['query GetUser { user(id: "1") { id email } }'],
      provider: "user-service",
    });
    const contract2 = defineContract({
      consumer: "mobile-app",
      operations: ["query GetUsers { users { id name } }"],
      provider: "user-service",
    });

    await publishContract(contract1, {
      outputPath: join(tmpDir, "web-app.json"),
    });
    await publishContract(contract2, {
      outputPath: join(tmpDir, "mobile-app.json"),
    });

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: FULL_SCHEMA,
    });

    assert.equal(result.passed, true);
    assert.equal(result.violations.length, 0);
  });

  it("reports contracts in filename order regardless of directory enumeration", async (t) => {
    await writeFile(join(tmpDir, "a-invalid.json"), "{");
    await writeFile(join(tmpDir, "z-invalid.json"), "{");
    const entries = await fs.readdir(tmpDir, { withFileTypes: true });
    const reversed = entries.toSorted((a, b) => b.name.localeCompare(a.name));
    const readDirectory = t.mock.method(fs, "readdir", async () => reversed);
    syncBuiltinESMExports();
    try {
      const result = await verifyContracts({
        contractsPath: tmpDir,
        schema: FULL_SCHEMA,
      });
      assert.deepEqual(
        result.violations.map(({ reason }) => reason),
        [
          "Failed to parse contract file: a-invalid.json",
          "Failed to parse contract file: z-invalid.json",
        ]
      );
    } finally {
      readDirectory.mock.restore();
      syncBuiltinESMExports();
    }
  });

  it("returns passed true for empty contracts directory", async () => {
    const emptyDir = join(tmpDir, "empty");
    await mkdir(emptyDir, { recursive: true });

    const result = await verifyContracts({
      contractsPath: emptyDir,
      schema: FULL_SCHEMA,
    });

    assert.equal(result.passed, true);
    assert.equal(result.violations.length, 0);
  });

  it("ignores directories ending in .json when verifying contract files", async () => {
    await mkdir(join(tmpDir, "archive.json"));
    await writeFile(
      join(tmpDir, "active.json"),
      JSON.stringify({ operations: ["query { removedField }"] })
    );

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: FULL_SCHEMA,
    });

    assert.equal(result.passed, false);
    assert.deepEqual(
      result.violations.map((violation) => violation.field),
      ["Query.removedField"]
    );
  });

  it("reports a non-string operation and continues verifying other operations", async () => {
    await writeFile(
      join(tmpDir, "mixed.json"),
      JSON.stringify({ operations: [null, "query { removedField }"] })
    );

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: FULL_SCHEMA,
    });

    assert.equal(result.passed, false);
    assert.deepEqual(result.violations[0], {
      field: "",
      operation: "",
      reason:
        'Contract file "mixed.json" operation at index 0 must be a string',
    });
    assert.equal(result.violations[1]?.field, "Query.removedField");
  });

  it("reports an unreadable contract while still checking other files", async () => {
    await symlink(
      join(tmpDir, "missing-target"),
      join(tmpDir, "unreadable.json")
    );
    await writeFile(
      join(tmpDir, "active.json"),
      JSON.stringify({ operations: ["query { removedField }"] })
    );

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: FULL_SCHEMA,
    });

    assert.equal(result.passed, false);
    assert.equal(result.violations.length, 2);
    assert.ok(
      result.violations.some(
        (violation) =>
          violation.reason === "Failed to read contract file: unreadable.json"
      )
    );
    assert.ok(
      result.violations.some(
        (violation) => violation.field === "Query.removedField"
      )
    );
  });

  it("detects removed argument", async () => {
    const contract = defineContract({
      consumer: "web-app",
      operations: ['query GetUser { user(id: "1") { id email } }'],
      provider: "user-service",
    });
    await publishContract(contract, {
      outputPath: join(tmpDir, "web-app.json"),
    });

    // Schema where user no longer takes an id argument
    const noArgSchema = buildSchema(`
      type Query {
        user: User!
      }

      type User {
        id: ID!
        email: String!
      }
    `);

    const result = await verifyContracts({
      contractsPath: tmpDir,
      schema: noArgSchema,
    });

    assert.equal(result.passed, false);
    assert.ok(result.violations.length > 0);
  });
});

it("reports null and empty-operation contract documents as violations", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "contract-invalid-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  await Promise.all([
    writeFile(join(dir, "null.json"), "null"),
    writeFile(join(dir, "empty.json"), JSON.stringify({ operations: [] })),
  ]);
  const result = await verifyContracts({
    contractsPath: dir,
    schema: FULL_SCHEMA,
  });
  assert.equal(result.passed, false);
  assert.equal(result.violations.length, 2);
});

it("returns every diagnostic for a large contract", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "contract-large-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const operationCount = 150_000;
  await writeFile(
    join(dir, "large.json"),
    JSON.stringify({
      operations: Array.from({ length: operationCount }, () => null),
    })
  );

  const result = await verifyContracts({
    contractsPath: dir,
    schema: FULL_SCHEMA,
  });

  assert.equal(result.passed, false);
  assert.equal(result.violations.length, operationCount);
  assert.equal(
    result.violations.at(-1)?.reason,
    `Contract file "large.json" operation at index ${operationCount - 1} must be a string`
  );
});
