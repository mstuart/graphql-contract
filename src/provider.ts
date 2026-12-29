import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkOperationCompatibility } from "./matchers";
import type {
  ContractViolation,
  GraphQLContract,
  VerifyContractsOptions,
  VerifyContractsResult,
} from "./types";

function createErrorWithCause(message: string, cause: unknown): Error {
  const error = new Error(message);
  Object.defineProperty(error, "cause", { value: cause });
  return error;
}

export async function verifyContracts(
  opts: VerifyContractsOptions
): Promise<VerifyContractsResult> {
  const { schema, contractsPath } = opts;
  const violations: ContractViolation[] = [];

  let files: string[];
  try {
    const entries = await readdir(contractsPath, { withFileTypes: true });
    files = entries
      .filter((entry) => !entry.isDirectory() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort();
  } catch (err) {
    throw createErrorWithCause(
      `Failed to read contracts directory: ${(err as Error).message}`,
      err
    );
  }

  if (files.length === 0) {
    return { passed: true, violations: [] };
  }

  const violationGroups = await Promise.all(
    files.map(async (file) => {
      const fileViolations: ContractViolation[] = [];
      const filePath = join(contractsPath, file);
      let raw: string;
      try {
        raw = await readFile(filePath, "utf-8");
      } catch {
        fileViolations.push({
          field: "",
          operation: "",
          reason: `Failed to read contract file: ${file}`,
        });
        return fileViolations;
      }

      let contract: Partial<GraphQLContract> | null;
      try {
        contract = JSON.parse(raw) as Partial<GraphQLContract>;
      } catch {
        fileViolations.push({
          field: "",
          operation: "",
          reason: `Failed to parse contract file: ${file}`,
        });
        return fileViolations;
      }

      if (
        !Array.isArray(contract?.operations) ||
        contract.operations.length === 0
      ) {
        fileViolations.push({
          field: "",
          operation: "",
          reason: `Contract file "${file}" has no non-empty operations array`,
        });
        return fileViolations;
      }

      const operations: unknown[] = contract.operations;
      for (const [index, operation] of operations.entries()) {
        if (typeof operation === "string") {
          fileViolations.push(
            ...checkOperationCompatibility(operation, schema)
          );
        } else {
          fileViolations.push({
            field: "",
            operation: "",
            reason: `Contract file "${file}" operation at index ${index} must be a string`,
          });
        }
      }
      return fileViolations;
    })
  );
  violations.push(...violationGroups.flat());

  return {
    passed: violations.length === 0,
    violations,
  };
}
