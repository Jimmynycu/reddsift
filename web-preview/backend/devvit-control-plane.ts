import {
  API_VERSION,
  BEHAVIOR_VERSION,
  hasApiError,
  type ActivityEvent,
  type ApiResponse,
  type AttentionRecord,
  type BootstrapData,
  type CommandRecord,
  type CommandRequest,
  type CommunitySuggestion,
  type ConnectionStatus,
  type HealthData,
  type ResolveCommunityResult,
  type RulePreviewRequest,
  type RulePreviewResult,
  type SaveConfigurationRequest,
  type VersionedConfiguration,
} from "../../packages/relay-contract/src/index.ts";
import {
  ControlPlaneError,
  type ControlPlaneService,
} from "./control-plane.ts";
import { inMemoryControlPlane } from "./in-memory-control-plane.ts";

export type ControlPlaneBindings = {
  DEVVIT_CONTROL_BASE_URL?: string;
  DEVVIT_CONTROL_TOKEN?: string;
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class DevvitControlPlane implements ControlPlaneService {
  private readonly apiBaseUrl: URL;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;

  constructor(baseUrl: string, token: string, fetchImpl: FetchLike = fetch) {
    this.apiBaseUrl = normalizeApiBaseUrl(baseUrl);
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  health(): Promise<HealthData> {
    return Promise.resolve({
      status: "ok",
      backendMode: "devvit",
      contractVersion: API_VERSION,
      behaviorVersion: BEHAVIOR_VERSION,
    });
  }

  bootstrap(): Promise<BootstrapData> {
    return this.request<BootstrapData>("/snapshot");
  }

  getConfiguration(): Promise<VersionedConfiguration> {
    return this.request<VersionedConfiguration>("/configuration");
  }

  saveConfiguration(request: SaveConfigurationRequest): Promise<VersionedConfiguration> {
    return this.request<VersionedConfiguration>("/configuration", {
      method: "PUT",
      body: JSON.stringify(request),
    });
  }

  previewRules(request: RulePreviewRequest): Promise<RulePreviewResult> {
    return this.request<RulePreviewResult>("/rules-preview", {
      method: "POST",
      body: JSON.stringify(request),
    });
  }

  submitCommand(request: CommandRequest): Promise<CommandRecord> {
    return this.request<CommandRecord>("/commands", {
      method: "POST",
      body: JSON.stringify(request),
    });
  }

  getActivity(limit = 25): Promise<ActivityEvent[]> {
    return this.request<ActivityEvent[]>(`/activity?${new URLSearchParams({ limit: String(limit) })}`);
  }

  getAttention(): Promise<AttentionRecord[]> {
    return this.request<AttentionRecord[]>("/attention");
  }

  suggestCommunities(query: string, limit = 8): Promise<CommunitySuggestion[]> {
    return inMemoryControlPlane.suggestCommunities(query, limit);
  }

  resolveCommunity(input: string): Promise<ResolveCommunityResult> {
    return inMemoryControlPlane.resolveCommunity(input);
  }

  async getConnection(): Promise<ConnectionStatus> {
    return (await this.bootstrap()).connection;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = new URL(`${this.apiBaseUrl.pathname.replace(/\/$/, "")}${path}`, this.apiBaseUrl);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.token}`,
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
        redirect: "error",
        signal: init.signal ?? AbortSignal.timeout(10_000),
      });
    } catch {
      throw new ControlPlaneError({
        code: "BACKEND_UNAVAILABLE",
        message: "The Reddit-hosted control service could not be reached.",
        retryable: true,
      });
    }

    let envelope: ApiResponse<T>;
    try {
      envelope = (await response.json()) as ApiResponse<T>;
    } catch {
      throw new ControlPlaneError({
        code: "BACKEND_UNAVAILABLE",
        message: "The Reddit-hosted control service returned an invalid response.",
        retryable: true,
      });
    }

    if (!envelope || envelope.apiVersion !== API_VERSION) {
      throw new ControlPlaneError({
        code: "VERSION_UNSUPPORTED",
        message: "The control service uses an incompatible API version.",
        retryable: false,
      });
    }
    if (hasApiError(envelope)) {
      throw new ControlPlaneError(envelope.error, response.status);
    }
    if (!response.ok) {
      throw new ControlPlaneError({
        code: "BACKEND_UNAVAILABLE",
        message: "The Reddit-hosted control service rejected the request.",
        retryable: response.status >= 500,
      }, response.status);
    }
    return envelope.data;
  }
}

export function createControlPlaneService(
  bindings: ControlPlaneBindings,
  fetchImpl: FetchLike = fetch,
): ControlPlaneService {
  const baseUrl = bindings.DEVVIT_CONTROL_BASE_URL?.trim();
  const token = bindings.DEVVIT_CONTROL_TOKEN?.trim();
  if (baseUrl && token) return new DevvitControlPlane(baseUrl, token, fetchImpl);
  return inMemoryControlPlane;
}

function normalizeApiBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("DEVVIT_CONTROL_BASE_URL must be an absolute URL.");
  }
  const localHttp =
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
  if (url.protocol !== "https:" && !localHttp) {
    throw new Error("DEVVIT_CONTROL_BASE_URL must use HTTPS except for loopback development.");
  }
  if (url.username || url.password) {
    throw new Error("DEVVIT_CONTROL_BASE_URL must not contain credentials.");
  }
  const endpointPath = url.pathname.replace(/\/+$/, "");
  if (!endpointPath.endsWith("/external/control/v1")) {
    throw new Error("DEVVIT_CONTROL_BASE_URL must end with /external/control/v1.");
  }
  url.search = "";
  url.hash = "";
  url.pathname = `${endpointPath}/`;
  return url;
}
