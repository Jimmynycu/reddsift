import type {
  ActivityEvent,
  AttentionRecord,
  BootstrapData,
  CommandRecord,
  CommandRequest,
  CommunitySuggestion,
  ConnectionStatus,
  HealthData,
  ResolveCommunityResult,
  RulePreviewRequest,
  RulePreviewResult,
  SaveConfigurationRequest,
  VersionedConfiguration,
  ApiError,
} from "../../packages/relay-contract/src/index.ts";

export interface ControlPlaneService {
  health(): Promise<HealthData>;
  bootstrap(): Promise<BootstrapData>;
  getConfiguration(): Promise<VersionedConfiguration>;
  saveConfiguration(request: SaveConfigurationRequest): Promise<VersionedConfiguration>;
  previewRules(request: RulePreviewRequest): Promise<RulePreviewResult>;
  submitCommand(request: CommandRequest): Promise<CommandRecord>;
  getActivity(limit?: number): Promise<ActivityEvent[]>;
  getAttention(): Promise<AttentionRecord[]>;
  suggestCommunities(query: string, limit?: number): Promise<CommunitySuggestion[]>;
  resolveCommunity(input: string): Promise<ResolveCommunityResult>;
  getConnection(): Promise<ConnectionStatus>;
}

export class ControlPlaneError extends Error {
  readonly error: ApiError;
  readonly status: number;

  constructor(error: ApiError, status = statusForApiError(error)) {
    super(error.message);
    this.name = "ControlPlaneError";
    this.error = error;
    this.status = status;
  }
}

export function statusForApiError(error: ApiError): number {
  switch (error.code) {
    case "VALIDATION_FAILED":
    case "VERSION_UNSUPPORTED":
      return 400;
    case "FORBIDDEN":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "REVISION_CONFLICT":
    case "IDEMPOTENCY_CONFLICT":
    case "RELAY_BUSY":
      return 409;
    case "CAPABILITY_UNAVAILABLE":
      return 422;
    case "RATE_LIMITED":
      return 429;
    case "NOT_CONNECTED":
    case "BACKEND_UNAVAILABLE":
      return 503;
    case "INTERNAL":
      return 500;
  }
}

export function validationError(
  message: string,
  fieldErrors?: ApiError["fieldErrors"],
): ControlPlaneError {
  return new ControlPlaneError({
    code: "VALIDATION_FAILED",
    message,
    retryable: false,
    ...(fieldErrors?.length ? { fieldErrors } : {}),
  });
}
