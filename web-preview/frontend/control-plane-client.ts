import {
  API_VERSION,
  type ActivityEvent,
  type ApiError,
  type ApiResponse,
  type AttentionRecord,
  type BootstrapData,
  type CommandRecord,
  type CommandRequest,
  type CommunitySuggestion,
  type ConnectionStatus,
  type RelayConfiguration,
  type ResolveCommunityResult,
  type RulePreviewRequest,
  type RulePreviewResult,
  type SaveConfigurationRequest,
  type VersionedConfiguration,
} from "../../packages/relay-contract/src/index.ts";

export class ControlPlaneError extends Error {
  readonly status: number;
  readonly detail: ApiError;

  constructor(status: number, detail: ApiError) {
    super(detail.message);
    this.name = "ControlPlaneError";
    this.status = status;
    this.detail = detail;
  }
}

export type ControlPlaneClient = {
  bootstrap(signal?: AbortSignal): Promise<BootstrapData>;
  saveConfiguration(request: SaveConfigurationRequest): Promise<VersionedConfiguration>;
  previewRules(request: RulePreviewRequest): Promise<RulePreviewResult>;
  command(request: CommandRequest): Promise<CommandRecord>;
  activity(): Promise<ActivityEvent[]>;
  attention(): Promise<AttentionRecord[]>;
  suggestCommunities(query: string, limit?: number, signal?: AbortSignal): Promise<CommunitySuggestion[]>;
  resolveCommunity(input: string): Promise<ResolveCommunityResult>;
  connection(): Promise<ConnectionStatus>;
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function createControlPlaneClient(fetcher: FetchLike = fetch): ControlPlaneClient {
  return {
    bootstrap: (signal) => request<BootstrapData>(fetcher, "/api/v1/bootstrap", { signal }),
    saveConfiguration: (body) => request<VersionedConfiguration>(fetcher, "/api/v1/configuration", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    previewRules: (body) => request<RulePreviewResult>(fetcher, "/api/v1/rules/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    command: (body) => request<CommandRecord>(fetcher, "/api/v1/commands", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    activity: () => request<ActivityEvent[]>(fetcher, "/api/v1/activity?limit=25"),
    attention: () => request<AttentionRecord[]>(fetcher, "/api/v1/attention"),
    suggestCommunities: (query, limit = 8, signal) => request<CommunitySuggestion[]>(
      fetcher,
      `/api/v1/communities/suggest?q=${encodeURIComponent(query)}&limit=${limit}`,
      { signal },
    ),
    resolveCommunity: (input) => request<ResolveCommunityResult>(fetcher, "/api/v1/communities/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input }),
    }),
    connection: () => request<ConnectionStatus>(fetcher, "/api/v1/connection"),
  };
}

async function request<T>(fetcher: FetchLike, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetcher(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...init.headers,
    },
  });

  let payload: ApiResponse<T>;
  try {
    payload = await response.json() as ApiResponse<T>;
  } catch {
    throw new ControlPlaneError(response.status || 503, {
      code: "BACKEND_UNAVAILABLE",
      message: "The control API returned an unreadable response.",
      retryable: true,
    });
  }

  if (payload.apiVersion !== API_VERSION) {
    throw new ControlPlaneError(426, {
      code: "VERSION_UNSUPPORTED",
      message: `The frontend expects API ${API_VERSION}.`,
      retryable: false,
    });
  }
  if ("error" in payload) throw new ControlPlaneError(response.status, payload.error);
  if (!response.ok) {
    throw new ControlPlaneError(response.status, {
      code: "BACKEND_UNAVAILABLE",
      message: "The control API request failed.",
      retryable: response.status >= 500,
    });
  }
  return payload.data;
}

export function replaceConfiguration(
  current: RelayConfiguration,
  change: Partial<RelayConfiguration>,
): RelayConfiguration {
  return { ...current, ...change };
}
