// Golden language-service frames shared with the Swift contract test, which decodes each
// server frame and encodes each client frame back to the same JSON. Here each file parses
// with the backend's zod schema, so neither side can drift from the other alone.
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LANGUAGE_SERVICE_FEATURE_KINDS } from "../src/domain/languageService";
import {
  languageServiceClientFrameSchema,
  languageServiceServerFrameSchema
} from "../src/domain/languageServiceSchemas";
import type { LanguageServiceRegistryProjection } from "../src/editor/languageServices/types";

const framesDir = resolve(__dirname, "fixtures/languageServiceFrames");

/** The `GET /api/editor/language-services` body, the registry's safe projection. */
const registryProjectionSchema = z.object({
  protocolVersion: z.literal(1),
  services: z.array(z.object({
    id: z.string(),
    displayName: z.string(),
    configured: z.boolean(),
    enabled: z.boolean(),
    ready: z.boolean().optional(),
    languageIds: z.array(z.string()),
    featureKinds: z.array(z.enum(LANGUAGE_SERVICE_FEATURE_KINDS))
  }).strict())
}).strict() satisfies z.ZodType<{ protocolVersion: 1; services: LanguageServiceRegistryProjection[] }>;

async function frame(name: string): Promise<unknown> {
  return JSON.parse(await readFile(join(framesDir, name), "utf8")) as unknown;
}

describe("golden language-service frames", () => {
  it("has a file per client frame type, per server frame type, and the registry projection", async () => {
    const names = (await readdir(framesDir)).sort();
    expect(names).toEqual([
      "client-cancel.json", "client-change.json", "client-close.json", "client-open.json", "client-request.json",
      "registry.json",
      "server-diagnostics.json", "server-error.json", "server-response.json", "server-status.json"
    ]);
  });

  it.each(["client-open.json", "client-change.json", "client-request.json", "client-cancel.json", "client-close.json"])(
    "parses %s as a client frame", async (name) => {
      expect(languageServiceClientFrameSchema.safeParse(await frame(name)).success).toBe(true);
    }
  );

  it.each(["server-status.json", "server-diagnostics.json", "server-response.json", "server-error.json"])(
    "parses %s as a server frame", async (name) => {
      expect(languageServiceServerFrameSchema.safeParse(await frame(name)).success).toBe(true);
    }
  );

  it("parses the registry projection", async () => {
    expect(registryProjectionSchema.safeParse(await frame("registry.json")).success).toBe(true);
  });
});
