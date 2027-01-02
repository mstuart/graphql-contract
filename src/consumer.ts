import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Kind, parse } from "graphql";
import type {
  DefineContractOptions,
  GraphQLContract,
  PublishContractOptions,
} from "./types";

function createErrorWithCause(message: string, cause: unknown): Error {
  const error = new Error(message);
  Object.defineProperty(error, "cause", { value: cause });
  return error;
}

export function defineContract(opts: DefineContractOptions): GraphQLContract {
  if (typeof opts.consumer !== "string" || opts.consumer.trim() === "") {
    throw new Error("consumer name is required");
  }
  if (typeof opts.provider !== "string" || opts.provider.trim() === "") {
    throw new Error("provider name is required");
  }
  if (!Array.isArray(opts.operations) || opts.operations.length === 0) {
    throw new Error("at least one operation is required");
  }

  // Validate each operation is syntactically valid GraphQL
  for (const op of opts.operations) {
    if (typeof op !== "string") {
      throw new TypeError(
        "Invalid GraphQL operation: operation must be a string"
      );
    }
    try {
      const document = parse(op);
      if (
        !document.definitions.some(
          (definition) => definition.kind === Kind.OPERATION_DEFINITION
        ) ||
        document.definitions.some(
          (definition) =>
            definition.kind !== Kind.OPERATION_DEFINITION &&
            definition.kind !== Kind.FRAGMENT_DEFINITION
        )
      ) {
        throw new Error("Expected an executable GraphQL operation document");
      }
    } catch (err) {
      throw createErrorWithCause(
        `Invalid GraphQL operation: ${(err as Error).message}\nOperation: ${op}`,
        err
      );
    }
  }

  return {
    consumer: opts.consumer,
    createdAt: new Date().toISOString(),
    operations: [...opts.operations],
    provider: opts.provider,
  };
}

export async function publishContract(
  contract: GraphQLContract,
  opts: PublishContractOptions
): Promise<void> {
  const dir = dirname(opts.outputPath);
  await mkdir(dir, { recursive: true });
  await writeFile(opts.outputPath, JSON.stringify(contract, null, 2), "utf-8");
}
