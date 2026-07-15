import {
  API_VERSION,
  type ApiError,
  type ApiFailure,
  type ApiSuccess,
  type CommandRequest,
  type RulePreviewRequest,
  type SaveConfigurationRequest,
} from "../../packages/relay-contract/src/index.ts";
import {
  ControlPlaneError,
  type ControlPlaneService,
  statusForApiError,
  validationError,
} from "./control-plane.ts";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function routeApiRequest(
  request: Request,
  service: ControlPlaneService,
): Promise<Response> {
  const requestId = request.headers.get("x-request-id")?.slice(0, 128) || crypto.randomUUID();
  try {
    const requestedVersion = request.headers.get("x-community-relay-api-version");
    if (requestedVersion && requestedVersion !== API_VERSION) {
      throw new ControlPlaneError({
        code: "VERSION_UNSUPPORTED",
        message: `API version ${API_VERSION} is required.`,
        retryable: false,
      });
    }

    const url = new URL(request.url);
    const pathname = normalizePath(url.pathname);
    switch (pathname) {
      case "/api/v1/health":
        requireMethod(request, "GET");
        return success(await service.health(), requestId);
      case "/api/v1/bootstrap":
        requireMethod(request, "GET");
        return success(await service.bootstrap(), requestId);
      case "/api/v1/configuration":
        if (request.method === "GET") {
          return success(await service.getConfiguration(), requestId);
        }
        requireMethod(request, "PUT");
        return success(
          await service.saveConfiguration(await readJson<SaveConfigurationRequest>(request)),
          requestId,
        );
      case "/api/v1/rules/preview":
        requireMethod(request, "POST");
        return success(
          await service.previewRules(await readJson<RulePreviewRequest>(request)),
          requestId,
        );
      case "/api/v1/commands":
        requireMethod(request, "POST");
        return success(
          await service.submitCommand(await readJson<CommandRequest>(request)),
          requestId,
          202,
        );
      case "/api/v1/activity":
        requireMethod(request, "GET");
        return success(await service.getActivity(readLimit(url, 25)), requestId);
      case "/api/v1/attention":
        requireMethod(request, "GET");
        return success(await service.getAttention(), requestId);
      case "/api/v1/communities/suggest":
        requireMethod(request, "GET");
        if (!url.searchParams.get("q")?.trim()) {
          throw validationError("A community search term is required.", [
            { path: "q", code: "REQUIRED", message: "Enter at least one character." },
          ]);
        }
        return success(
          await service.suggestCommunities(url.searchParams.get("q") ?? "", readLimit(url, 8, 25)),
          requestId,
        );
      case "/api/v1/communities/resolve": {
        requireMethod(request, "POST");
        const body = await readJson<unknown>(request);
        if (!isRecord(body) || typeof body.input !== "string") {
          throw validationError("A Reddit community name or URL is required.");
        }
        return success(await service.resolveCommunity(body.input), requestId);
      }
      case "/api/v1/connection":
        requireMethod(request, "GET");
        return success(await service.getConnection(), requestId);
      default:
        throw new ControlPlaneError({
          code: "NOT_FOUND",
          message: "API endpoint not found.",
          retryable: false,
        });
    }
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      return failure(error.error, requestId, error.status);
    }
    return failure(
      {
        code: "INTERNAL",
        message: "The control API could not complete the request.",
        retryable: false,
      },
      requestId,
      500,
    );
  }
}

function normalizePath(pathname: string): string {
  if (pathname === "/api/v1/") return "/api/v1";
  return pathname.length > 1 ? pathname.replace(/\/$/, "") : pathname;
}

function requireMethod(request: Request, expected: string): void {
  if (request.method !== expected) {
    throw new ControlPlaneError(
      {
        code: "NOT_FOUND",
        message: `Use ${expected} for this endpoint.`,
        retryable: false,
      },
      405,
    );
  }
}

async function readJson<T>(request: Request): Promise<T> {
  const text = await request.text();
  if (!text) throw validationError("A JSON request body is required.");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw validationError("The request body must be valid JSON.");
  }
}

function success<T>(data: T, requestId: string, status = 200): Response {
  const envelope: ApiSuccess<T> = { apiVersion: API_VERSION, requestId, data };
  return new Response(JSON.stringify(envelope), {
    status,
    headers: JSON_HEADERS,
  });
}

function failure(error: ApiError, requestId: string, status = statusForApiError(error)): Response {
  const envelope: ApiFailure = { apiVersion: API_VERSION, requestId, error };
  return new Response(JSON.stringify(envelope), {
    status,
    headers: JSON_HEADERS,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readLimit(url: URL, fallback: number, maximum = 100): number {
  const raw = url.searchParams.get("limit");
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw validationError(`Limit must be a whole number from 1 to ${maximum}.`, [
      { path: "limit", code: "OUT_OF_RANGE", message: `Use a whole number from 1 to ${maximum}.` },
    ]);
  }
  return value;
}
