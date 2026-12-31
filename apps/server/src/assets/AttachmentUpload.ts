// oxlint-disable effecttsgo/node-builtin-import -- exclusive copy and streaming hashes are filesystem boundaries missing from Effect's API.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import {
  ATTACHMENT_UPLOAD_URL_TTL_MS,
  AttachmentUploadSigningKeyError,
  type AttachmentCreateUploadUrlInput,
} from "@t3tools/contracts/assets";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { isSvgAttachment } from "@t3tools/shared/image";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import {
  attachmentFileExtension,
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  resolveAttachmentPathById,
  sweepStalePendingAttachments,
} from "../attachmentStore.ts";
import { attachmentStoragePaths, resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../auth/utils.ts";
import * as AssetSigner from "./AssetSigner.ts";
import * as ServerConfig from "../config.ts";
import { fileSystemBlockSize } from "../fileSystemBlockSize.ts";
import { inferImageExtension } from "../imageMime.ts";
import * as DocumentText from "../provider/DocumentText.ts";

export const ATTACHMENT_UPLOAD_ROUTE_PREFIX = "/api/attachments/upload";

export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;

// Only the next contiguous chunk may continue a signed upload. A waiting transfer owns
// one exclusive descriptor, so a later request never reopens a path for appending.
interface WaitingUpload {
  readonly path: string;
  readonly handle: NodeFSP.FileHandle;
  readonly offset: number;
  readonly timer: Fiber.Fiber<void>;
}
const waitingUploads = new Map<string, WaitingUpload>();
const writingUploads = new Set<string>();

async function discardWaitingUpload(id: string, expired?: NodeFSP.FileHandle) {
  const waiting = waitingUploads.get(id);
  if (!waiting || (expired && waiting.handle !== expired)) return;
  waitingUploads.delete(id);
  if (!expired) waiting.timer.interruptUnsafe();
  await waiting.handle.close().catch(() => undefined);
  await NodeFSP.unlink(waiting.path).catch(() => undefined);
}

const PENDING_ATTACHMENT_SWEEP_INTERVAL_MS = 15 * 60_000;
const lastPendingSweepByDirectory = new Map<string, number>();

const AttachmentUploadClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("attachment-upload"),
  type: Schema.Literals(["image", "file"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("image" as const)),
  ),
  attachmentId: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  expiresAt: Schema.Number,
});
export type AttachmentUploadClaims = typeof AttachmentUploadClaims.Type;

const attachmentUploadClaimsJson = Schema.fromJsonString(AttachmentUploadClaims);
const decodeAttachmentUploadClaims = Schema.decodeUnknownOption(attachmentUploadClaimsJson);
const encodeAttachmentUploadClaims = Schema.encodeSync(attachmentUploadClaimsJson);

function decodeClaims(encodedPayload: string): AttachmentUploadClaims | null {
  try {
    return Option.getOrNull(decodeAttachmentUploadClaims(base64UrlDecodeUtf8(encodedPayload)));
  } catch {
    return null;
  }
}

export const issueAttachmentUploadUrl = Effect.fn("AttachmentUpload.issueUrl")(function* (
  input: AttachmentCreateUploadUrlInput,
) {
  const config = yield* ServerConfig.ServerConfig;
  const nowMs = yield* Clock.currentTimeMillis;
  const previousSweep = lastPendingSweepByDirectory.get(config.attachmentsDir);
  if (
    previousSweep === undefined ||
    nowMs - previousSweep >= PENDING_ATTACHMENT_SWEEP_INTERVAL_MS
  ) {
    lastPendingSweepByDirectory.set(config.attachmentsDir, nowMs);
    const swept = sweepStalePendingAttachments({
      attachmentsDir: config.attachmentsDir,
      nowMs,
    });
    if (swept.deleted > 0) {
      yield* Effect.logInfo("Removed expired attachment uploads.", { deleted: swept.deleted });
    }
  }

  const attachmentType = input.type ?? "image";
  const name =
    attachmentType === "file" && isSvgAttachment(input) && !/\.svg$/i.test(input.name)
      ? `${input.name}.svg`
      : input.name;
  const attachmentId = createPendingAttachmentId(
    attachmentType === "file" ? attachmentFileExtension(name) : undefined,
  );
  const expiresAt = nowMs + ATTACHMENT_UPLOAD_URL_TTL_MS;
  const encodedPayload = base64UrlEncode(
    encodeAttachmentUploadClaims({
      version: 1,
      kind: "attachment-upload",
      type: attachmentType,
      attachmentId,
      name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      expiresAt,
    }),
  );

  const signer = yield* AssetSigner.AssetSigner;
  const signature = yield* signer
    .sign(encodedPayload)
    .pipe(Effect.mapError((cause) => new AttachmentUploadSigningKeyError({ cause })));
  return {
    attachmentId,
    relativeUrl: `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/${encodedPayload}.${signature}`,
    ...(input.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES
      ? { chunkBytes: UPLOAD_CHUNK_BYTES }
      : {}),
    expiresAt,
  };
});

export const validateAttachmentUploadToken = Effect.fn("AttachmentUpload.validateToken")(function* (
  token: string,
  offset?: number,
) {
  const [encodedPayload, signature, unexpectedSegment] = token.split(".");
  if (!encodedPayload || !signature || unexpectedSegment) {
    return null;
  }

  const signer = yield* AssetSigner.AssetSigner;
  const verified = yield* signer.verify(encodedPayload, signature).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to load the attachment upload signing key.", { cause }),
    ),
    Effect.orElseSucceed(() => false),
  );
  if (!verified) {
    return null;
  }

  const claims = decodeClaims(encodedPayload);
  if (!claims) return null;
  // Like a single long POST, a transfer started before expiry may finish. An idle
  // descriptor expires independently and an expired token cannot start over.
  if (claims.expiresAt <= (yield* Clock.currentTimeMillis)) {
    if (!offset || waitingUploads.get(claims.attachmentId)?.offset !== offset) return null;
  }
  return claims;
});

const LARGE_UPLOAD_FREE_SPACE_RESERVE_BYTES = 1024 * 1024 * 1024;

export const FreeDiskBytes = Context.Reference<(directory: string) => Effect.Effect<number>>(
  "t3/assets/AttachmentUpload/FreeDiskBytes",
  {
    defaultValue: () => (directory) =>
      Effect.promise(() =>
        NodeFSP.statfs(directory).then(
          (disk) => disk.bavail * fileSystemBlockSize(disk),
          // A file system that does not report free space must not block uploads.
          () => Number.POSITIVE_INFINITY,
        ),
      ),
  },
);

/** Disk room held for the large uploads in progress, by attachments directory. */
const largeUploadClaimedBytes = new Map<string, number>();
const largeUploadCumulativeClaimedBytes = new Map<string, number>();

/**
 * Holds disk room for a large upload until the scope closes, or gives false when there is none.
 * A send copies the upload into its thread, so a file needs its size twice, plus a reserve.
 * The free space is sampled before the check, so each upload in progress keeps its whole claim.
 * The check and the claim are one synchronous step, so two requests cannot take the same room.
 */
const reserveLargeUploadSpace = (directory: string, sizeBytes: number, alreadyStored = 0) => {
  const claimBytes = sizeBytes * 2 - alreadyStored;
  const claimedBytes = () => largeUploadClaimedBytes.get(directory) ?? 0;
  const cumulativeClaimedBytes = () => largeUploadCumulativeClaimedBytes.get(directory) ?? 0;
  return Effect.acquireRelease(
    Effect.gen(function* () {
      const readFreeDiskBytes = yield* FreeDiskBytes;
      const claimedAtSample = claimedBytes();
      const cumulativeAtSample = cumulativeClaimedBytes();
      const freeBytes = yield* readFreeDiskBytes(directory);
      // An upload active at or reserved during the sample may not show in it, so its claim counts.
      const claimed = claimedAtSample + (cumulativeClaimedBytes() - cumulativeAtSample);
      if (freeBytes < LARGE_UPLOAD_FREE_SPACE_RESERVE_BYTES + claimed + claimBytes) {
        return false;
      }
      largeUploadClaimedBytes.set(directory, claimedBytes() + claimBytes);
      largeUploadCumulativeClaimedBytes.set(directory, cumulativeClaimedBytes() + claimBytes);
      return true;
    }),
    (reserved) =>
      Effect.sync(() => {
        if (reserved) largeUploadClaimedBytes.set(directory, claimedBytes() - claimBytes);
      }),
  );
};

const insufficientStorage = {
  ok: false,
  status: 507,
  detail: "Not enough disk space for this file.",
} as const;

export type StoreAttachmentUploadResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly detail: string };

export const storeAttachmentUpload = Effect.fn("AttachmentUpload.store")(function* (
  claims: AttachmentUploadClaims,
  body: Uint8Array | HttpServerRequest.HttpServerRequest["stream"],
  offset?: number,
) {
  const chunked = offset !== undefined;
  const start = offset ?? 0;
  const expected = chunked
    ? Math.min(UPLOAD_CHUNK_BYTES, claims.sizeBytes - start)
    : claims.sizeBytes;
  if (
    chunked &&
    (claims.type !== "file" ||
      claims.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      start % UPLOAD_CHUNK_BYTES !== 0 ||
      expected <= 0)
  ) {
    return { ok: false, status: 400, detail: "Invalid upload offset." };
  }
  if (body instanceof Uint8Array && body.byteLength !== expected) {
    return {
      ok: false,
      status: 400,
      detail: `Body was ${body.byteLength} bytes, expected ${expected}.`,
    } satisfies StoreAttachmentUploadResult;
  }

  const config = yield* ServerConfig.ServerConfig;
  const extension =
    claims.type === "file"
      ? attachmentFileExtension(claims.name)
      : inferImageExtension({ mimeType: claims.mimeType, fileName: claims.name });
  const relativePath = `${claims.attachmentId}${extension}`;
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath,
  });
  const random = yield* SecureRandom.SecureRandom;
  const partId = yield* random.uuidV4();
  const freshPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${relativePath}.${partId}.part`,
  });
  if (!finalPath || !freshPath) {
    return { ok: false, status: 500, detail: "Failed to resolve attachment path." };
  }

  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const id = claims.attachmentId;
  const waiting = chunked ? waitingUploads.get(id) : undefined;
  if (chunked) {
    if (writingUploads.has(id) || (waiting?.offset ?? 0) !== start) {
      return { ok: false, status: 409, detail: "Unexpected upload offset." };
    }
    writingUploads.add(id);
    if (waiting) {
      waiting.timer.interruptUnsafe();
      waitingUploads.delete(id);
    }
  }
  const partPath = waiting?.path ?? freshPath;
  const fileOperation = <A>(method: string, run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        PlatformError.systemError({
          _tag: "Unknown",
          module: "FileSystem",
          method,
          pathOrDescriptor: partPath,
          cause,
        }),
    });
  let handle = waiting?.handle;
  let keepPartial = false;
  let receivedBytes = 0;
  const bodyStream = body instanceof Uint8Array ? Stream.make(body) : body;
  return yield* Effect.gen(function* () {
    const directory = path.dirname(finalPath);
    // Made first, so a new attachments directory still gets its free space checked.
    yield* fileSystem.makeDirectory(directory, { recursive: true });
    if (
      claims.sizeBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES &&
      !(yield* reserveLargeUploadSpace(directory, claims.sizeBytes, start))
    ) {
      return insufficientStorage;
    }
    const bounded = bodyStream.pipe(
      Stream.takeWhile((chunk) => {
        receivedBytes += chunk.byteLength;
        return receivedBytes <= expected;
      }),
    );
    if (chunked) {
      if (!handle) {
        yield* Effect.uninterruptible(
          fileOperation("open", async () => {
            handle = await NodeFSP.open(partPath, "wx", 0o600);
          }),
        );
      }
      const writer = handle!;
      yield* Stream.runForEach(bounded, (chunk) =>
        fileOperation("write", () => writer.writeFile(chunk)),
      );
    } else {
      yield* Stream.run(bounded, fileSystem.sink(partPath));
    }
    if (receivedBytes !== expected) {
      return {
        ok: false,
        status: 400,
        detail: `Body was ${receivedBytes} bytes, expected ${expected}.`,
      } satisfies StoreAttachmentUploadResult;
    }
    if (handle) {
      const next = start + receivedBytes;
      if (next < claims.sizeBytes) {
        // The idle deadline spans separate HTTP request scopes.
        const pending = handle;
        const timer = yield* Effect.sleep("5 minutes").pipe(
          Effect.andThen(Effect.promise(() => discardWaitingUpload(id, pending))),
          Effect.forkDetach,
        );
        waitingUploads.set(id, { path: partPath, handle: pending, offset: next, timer });
        keepPartial = true;
        return { ok: true } satisfies StoreAttachmentUploadResult;
      }
      const stat = yield* fileOperation("stat", () => handle!.stat());
      if (stat.size !== claims.sizeBytes) {
        return { ok: false, status: 400, detail: "Incomplete upload." };
      }
      yield* fileOperation("close", () => handle!.close());
      handle = undefined;
    }
    // Publishing without replacement keeps an upload and its cached text immutable.
    const published = yield* fileSystem.link(partPath, finalPath).pipe(
      Effect.as(true),
      Effect.catch((error) => {
        if (error.reason._tag === "AlreadyExists") return Effect.succeed(false);
        return Effect.tryPromise({
          try: () => NodeFSP.copyFile(partPath, finalPath, NodeFSP.constants.COPYFILE_EXCL),
          catch: (cause) =>
            PlatformError.systemError({
              _tag:
                cause instanceof Error && "code" in cause && cause.code === "EEXIST"
                  ? "AlreadyExists"
                  : "Unknown",
              module: "FileSystem",
              method: "copyFile",
              pathOrDescriptor: finalPath,
              cause,
            }),
        }).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => error.reason._tag === "AlreadyExists",
            () => Effect.succeed(false),
          ),
        );
      }),
    );
    if (!published) {
      if (Number((yield* fileSystem.stat(finalPath)).size) !== claims.sizeBytes) {
        return { ok: false, status: 409, detail: "Attachment already uploaded." };
      }
      const hashes = yield* Effect.forEach([partPath, finalPath], (file) =>
        fileSystem.stream(file).pipe(
          Stream.runFold(
            () => NodeCrypto.createHash("sha256"),
            (hash, chunk) => hash.update(chunk),
          ),
          Effect.map((hash) => hash.digest("hex")),
        ),
      );
      if (hashes[0] !== hashes[1]) {
        return { ok: false, status: 409, detail: "Attachment already uploaded." };
      }
    }
    const documents = yield* DocumentText.DocumentText;
    yield* documents.ensure(finalPath);
    return { ok: true } satisfies StoreAttachmentUploadResult;
  }).pipe(
    Effect.scoped,
    Effect.catchIf(
      (error) =>
        PlatformError.isPlatformError(error) &&
        error.reason.module === "FileSystem" &&
        error.reason.cause instanceof Error &&
        "code" in error.reason.cause &&
        error.reason.cause.code === "ENOSPC",
      () => Effect.succeed(insufficientStorage),
    ),
    Effect.catch((cause) =>
      Effect.logError("Failed to persist attachment upload.", {
        attachmentId: claims.attachmentId,
        cause,
      }).pipe(
        Effect.as({
          ok: false,
          status: 500,
          detail: "Failed to persist upload.",
        } satisfies StoreAttachmentUploadResult),
      ),
    ),
    Effect.ensuring(
      Effect.gen(function* () {
        if (chunked) writingUploads.delete(id);
        if (keepPartial) return;
        if (handle) yield* Effect.promise(() => handle!.close().catch(() => undefined));
        yield* fileSystem.remove(partPath, { force: true }).pipe(Effect.ignore);
      }),
    ),
  );
});

export const deletePendingAttachment = Effect.fn("AttachmentUpload.deletePending")(function* (
  attachmentId: string,
) {
  if (parseThreadSegmentFromAttachmentId(attachmentId) !== PENDING_ATTACHMENT_THREAD_SEGMENT) {
    return;
  }

  const config = yield* ServerConfig.ServerConfig;
  yield* Effect.promise(() => discardWaitingUpload(attachmentId));
  const attachmentPath = resolveAttachmentPathById({
    attachmentsDir: config.attachmentsDir,
    attachmentId,
  });
  if (!attachmentPath) {
    return;
  }

  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.forEach(
    attachmentStoragePaths(attachmentPath),
    (path) => fileSystem.remove(path, { force: true }).pipe(Effect.ignore),
    { discard: true },
  );
});
