// Hand-written response contracts for the FastAPI backend.
//
// The routes return plain dictionaries, so OpenAPI has no response schema for
// them (see api.generated.ts for the request models it does describe). These
// interfaces name the payloads the UI reads, and tests/test_api_contract.py
// asserts that the critical routes keep emitting those fields. Index signatures
// keep unknown future fields legal without pretending to know them.

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'TRACE';

/** Supported Postman-style variable value coercions. */
export type VariableType = 'string' | 'integer' | 'float' | 'boolean';

/** One editable key/value row, as stored by the backend. */
export interface ValueRow {
  enabled: boolean;
  key: string;
  value: string | number | boolean | null;
  type?: VariableType;
  description?: string;
}

/** Request shape sent through the backend proxy. */
export interface ApiRequest {
  method: HttpMethod;
  url: string;
  headers: Record<string, string>;
  query_params: Record<string, unknown>;
  body?: string | Record<string, unknown> | unknown[] | null;
  body_type?: RequestBodyType;
  body_fields?: RequestBodyField[];
  timeout_seconds?: number;
  project_id?: string;
  collection_id?: string;
}

export type RequestBodyType = 'json' | 'text' | 'xml' | 'urlencoded' | 'multipart';

/** Persisted form field definition. File bytes are supplied only at send time. */
export interface RequestBodyField {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  kind: 'text' | 'file';
  description?: string;
  filename?: string;
}

/** A request saved in a collection. */
export interface SavedRequest {
  id: string;
  name: string;
  method: HttpMethod;
  url: string;
  headers: ValueRow[] | Record<string, string>;
  query_params: ValueRow[] | Record<string, unknown>;
  body?: unknown;
  body_type?: RequestBodyType;
  body_fields?: RequestBodyField[];
  include_body?: boolean;
  include_for_generation?: boolean;
  include?: boolean;
  assertions?: Assertions;
  contract?: Record<string, unknown>;
  source_excerpt?: string;
  deprecated?: boolean;
  collection_id?: string;
  folder_id?: string | null;
  auth?: RequestAuth;
  /** Pre-request and post-response scripts, run in the browser on Send. */
  scripts?: RequestScripts;
  [key: string]: unknown;
}

/** Scripts saved on a request or a collection. Empty strings mean no script. */
export interface RequestScripts {
  pre_request?: string;
  post_response?: string;
}

/** One pm.test result from a script run. */
export interface ScriptTestResult {
  name: string;
  passed: boolean;
  skipped?: boolean;
  error: string;
  /** Which script ran the test: "Collection" or "Request". */
  script: string;
  phase?: 'pre' | 'post';
}

/** One console line written by a script. */
export interface ScriptConsoleLine {
  level: 'log' | 'info' | 'warn' | 'error';
  text: string;
  script: string;
  phase: 'pre' | 'post';
}

/** The error that stopped a script, with its line in the script when known. */
export interface ScriptError {
  script: string;
  message: string;
  line: number | null;
  phase?: 'pre' | 'post';
}

/** Tests, console output and errors from the scripts of one send. */
export interface ScriptRun {
  tests: ScriptTestResult[];
  console: ScriptConsoleLine[];
  errors: ScriptError[];
}

/** A request as the runner or ai.runRequest sent it, with credential values masked. */
export interface SentRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  truncated?: boolean;
}

/** A response kept with a runner step; the body may be trimmed. */
export interface RunResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  elapsed_ms: number;
  size: number;
  truncated?: boolean;
}

/** How one runner step ended. */
export type RunStepOutcome = 'passed' | 'failed' | 'error' | 'skipped';

/** One request sent by the collection runner. */
export interface CollectionRunStep {
  index: number;
  /** Zero-based iteration. */
  iteration: number;
  request_id: string;
  name: string;
  path: string;
  method: string;
  outcome: RunStepOutcome;
  error?: string | null;
  sent?: SentRequest | null;
  response?: RunResponse | null;
  tests: ScriptTestResult[];
  console: ScriptConsoleLine[];
  errors: ScriptError[];
  duration_ms: number;
}

/** Totals of a collection run. */
export interface CollectionRunSummary {
  requests: number;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  tests_passed: number;
  tests_failed: number;
  iterations: number;
  iterations_done: number;
  total_ms: number;
  avg_response_ms: number;
}

/** The data file of a run: its columns and (up to 100 of) its rows. */
export interface RunDataFile {
  name: string;
  columns: string[];
  rows: Array<Record<string, string>>;
  total_rows: number;
}

/** Settings a collection run used. */
export interface CollectionRunConfig {
  collection_id: string;
  folder_id: string | null;
  request_ids: string[];
  iterations: number;
  delay_ms: number;
  persist_variables: boolean;
  stop_on_failure: boolean;
  send_mode: 'direct' | 'proxy';
  environment_name?: string | null;
  data_file?: RunDataFile | null;
}

/** How a collection run ended. */
export type CollectionRunStatus = 'completed' | 'stopped' | 'failed';

/** A saved collection run; list rows leave out config and results. */
export interface CollectionRunRecord {
  id: string;
  project_id: string;
  collection_id: string | null;
  folder_id: string | null;
  name: string;
  status: CollectionRunStatus;
  message?: string;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  summary: CollectionRunSummary;
  config?: CollectionRunConfig;
  results?: CollectionRunStep[];
  created_at: string;
  created_by?: string | null;
}

/** Authentication configuration stored on a request or its containing collection. */
export interface RequestAuth {
  mode: 'inherit' | 'none' | 'bearer' | 'basic' | 'apiKey';
  token?: string;
  username?: string;
  password?: string;
  apiKeyHeader?: string;
  apiKey?: string;
}

/** Authentication configuration that can be saved on a collection. */
export type CollectionAuth = Omit<RequestAuth, 'mode'> & {
  mode: 'none' | 'bearer' | 'basic' | 'apiKey';
};

/** A folder inside a collection. */
export interface CollectionFolder {
  id: string;
  project_id: string;
  collection_id: string;
  name: string;
  ordinal: number;
  created_at?: string;
  updated_at?: string;
}

/** A saved request collection. */
export interface Collection {
  id: string;
  name: string;
  requests: SavedRequest[];
  folders?: CollectionFolder[];
  variables?: ValueRow[];
  auth?: CollectionAuth;
  /** Scripts that run before and after every request in the collection. */
  scripts?: RequestScripts;
  [key: string]: unknown;
}

/** A project environment containing variables. */
export interface ProjectEnvironment {
  id: string;
  project_id: string;
  name: string;
  is_active: boolean;
  variables: ValueRow[];
  created_at?: string;
  updated_at?: string;
}

/** A saved response example for an endpoint. */
export interface EndpointResponse {
  id: string;
  project_id: string;
  endpoint_id: string;
  name: string;
  status_code: number;
  headers: Record<string, string>;
  body: string;
  elapsed_ms: number;
  created_at: string;
}

/** One assertion instance. */
export interface AssertionConfig {
  id?: string;
  enabled: boolean;
  expected_status?: number | '';
  value?: string;
  fields?: string[];
  path?: string;
  expected_value?: string;
  schema?: string;
}

/** Repeatable assertion groups used by playground runs and test cases. */
export interface Assertions {
  status: AssertionConfig[];
  body_contains: AssertionConfig[];
  body_contains_fields: AssertionConfig[];
  jsonpath: AssertionConfig[];
  response_schema: AssertionConfig[];
}

/** One assertion outcome returned by the backend. */
export interface AssertionResult {
  type: string;
  passed: boolean;
  detail: string;
}

/** Result of sending one HTTP request. */
export interface HttpResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  elapsed_ms: number;
  assertion_results?: AssertionResult[];
  assertions_passed?: boolean;
}

/** One response-to-request value mapping inside a flow step. */
export interface VariableMapping {
  mapping_id?: string;
  /** Response JSONPath, optionally prefixed with a 1-based step number ("1:$.token"). */
  from: string;
  /**
   * headers.NAME, request.query.NAME, request.path.NAME, request.body[.FIELD],
   * or variables.NAME, which fills {{NAME}} in the step request and Field value assertions.
   */
  to: string;
  transform?: string;
  description?: string;
}

/** One step of a multi-endpoint flow test case. */
export interface FlowStep {
  step_id?: string;
  step_order: number;
  endpoint_id?: string | number;
  endpoint: ApiRequest & { id?: string; name?: string };
  description?: string;
  assertions?: Assertions;
  variable_mappings?: VariableMapping[];
  [key: string]: unknown;
}

/**
 * A generated or manually authored test case.
 *
 * Cases loaded for the pages come from `GET /test-cases?view=list`, which
 * leaves out generation provenance (`project_brief_versions`,
 * `knowledge_hub_versions`, `knowledge_fact_snapshot`) and the imported
 * `contract` and `source_excerpt` of the request copy and of each flow
 * step's endpoint. Saving such a case keeps the stored values.
 */
export interface TestCase {
  id: string;
  type: string;
  name: string;
  description?: string;
  request?: ApiRequest;
  is_flow?: boolean;
  steps?: FlowStep[];
  assertions?: Assertions;
  expected_status?: number | null;
  expected_body_contains?: string | null;
  case_kind?: string;
  case_collection_id?: string;
  case_collection_name?: string;
  test_collection_id?: string;
  test_collection_name?: string;
  manual_steps?: string[];
  /** Manual cases: the observable outcome that makes the scenario pass. */
  expected_result?: string;
  /** Manual cases: input values the tester uses. */
  test_data?: string;
  manual_status?: string;
  manual_failure_reason?: string;
  business_requirements?: string;
  run_business_requirements?: string;
  generation_requirements?: string;
  technique_tags?: string[];
  requirement_refs?: string[];
  project_brief_versions?: unknown[];
  knowledge_hub_versions?: unknown[];
  knowledge_fact_ids?: string[];
  superseded_by_activity_id?: string | null;
  revision_id?: string | null;
  source_case_id?: string | number | null;
  source_endpoint_id?: string;
  source_endpoint_name?: string;
  created_at?: string;
  [key: string]: unknown;
}

/** A reusable named selection of test cases. */
export interface TestRun {
  id: string;
  name: string;
  case_ids: string[];
  [key: string]: unknown;
}

/** Project-owned requirement used by plans, bug links, and the RTM. */
export interface ProjectRequirement {
  id: string;
  key?: string;
  title: string;
  description?: string;
  priority?: string;
  status?: string;
  case_ids?: string[];
  [key: string]: unknown;
}

/** A test plan: release scope, requirements, and the cases planned for it. */
export interface TestPlan {
  id: string;
  name: string;
  /** Draft, Active, or Completed. Older plans may have none. */
  status?: string;
  environment?: string;
  /** ISO date (YYYY-MM-DD) the plan should finish by. */
  target_date?: string;
  /** Scope and strategy; Release Sign-off reads it as the in-scope text. */
  description?: string;
  exit_criteria?: string;
  requirement_ids?: string[];
  case_ids?: string[];
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

/** One named release revision. */
export interface TestCaseRevision {
  id: string;
  label: string;
  notes?: string;
  case_ids?: string[];
  ordinal?: number;
  created_at?: string;
  [key: string]: unknown;
}

/** A project summary from the list route, or the full detail payload. */
export interface Project {
  id: string;
  name: string;
  description?: string;
  created_at?: string;
  updated_at?: string;
  collections?: Collection[];
  environments?: ProjectEnvironment[];
  general_case_collections?: Array<{ id: string; name: string; created_at?: string }>;
  endpoints?: SavedRequest[];
  test_cases?: TestCase[];
  test_runs?: TestRun[];
  test_case_revisions?: TestCaseRevision[];
  generation_order_ids?: string[];
  [key: string]: unknown;
}

/** A source cited by one assistant reply. */
export interface ChatSource {
  type?: string;
  id?: string;
  name?: string;
  method?: string;
  url?: string;
  collection_id?: string;
  collection_name?: string;
  scope_id?: string;
  status?: string;
  [key: string]: unknown;
}

/** One chat message. */
export interface ChatMessage {
  id?: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  ordinal: number;
  created_at?: string;
  knowledge_sources?: ChatSource[];
  endpoint_sources?: ChatSource[];
  provider_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** One conversation in a project. */
export interface ChatThread {
  id: string;
  project_id: string;
  title: string;
  model?: string | null;
  messages?: ChatMessage[];
  context_summary?: string;
  feature_brief?: string;
  archived?: boolean;
  created_at?: string;
  updated_at?: string;
  summary_through_ordinal?: number;
  [key: string]: unknown;
}

/** One Knowledge Hub page. */
export interface KnowledgeHubPage {
  id: string;
  project_id: string;
  scope_type: 'project' | 'feature' | 'microservice';
  name: string;
  current_content: string;
  current_version_number: number;
  microservice_scope_ids?: string[];
  related_feature_ids?: string[];
  [key: string]: unknown;
}

/** One immutable Knowledge Hub page version. */
export interface KnowledgeHubVersion {
  id: string;
  version_number: number;
  content: string;
  created_at?: string;
  source_thread_id?: string | null;
  [key: string]: unknown;
}

/** One clarifications question returned with a generation result. */
export type ClarificationQuestion = string | {
  id?: string;
  question?: string;
  why?: string;
  text?: string;
  [key: string]: unknown;
};

/** One requirement and whether the generated suite covers it. */
export interface RequirementCoverage {
  ref?: string;
  statement?: string;
  status?: string;
  requirement?: string;
  requirement_id?: string;
  description?: string;
  covered?: boolean;
  note?: string;
  case_ids?: string[];
  [key: string]: unknown;
}

/** Coverage report returned alongside generated cases. */
export interface CoverageSummary {
  requirements?: RequirementCoverage[];
  unsupported_claims?: string[];
  unsupported_coverage?: string[];
  note?: string;
  [key: string]: unknown;
}

/** One generation action from the activity log. */
export interface GenerationActivity {
  id: string;
  project_id: string;
  project_name?: string;
  action?: string;
  mode?: string;
  status?: string;
  timestamp?: string;
  created_at?: string;
  provider?: string;
  model?: string;
  finish_reason?: string;
  usage?: Record<string, unknown>;
  error?: string;
  gist?: string;
  prompt_messages?: unknown[];
  raw_response?: string;
  response_text?: string;
  coverage_summary?: CoverageSummary;
  clarification_questions?: ClarificationQuestion[];
  clarification_answers?: Record<string, string>;
  generated_case_ids?: string[];
  superseded_by_activity_id?: string | null;
  revision_id?: string | null;
  release_label?: string;
  [key: string]: unknown;
}

/** One knowledge-extraction event. */
export interface KnowledgeActivity {
  id: string;
  project_id: string;
  event?: string;
  source_type?: string;
  status?: string;
  created_at?: string;
  page_count?: number;
  proposal_count?: number;
  [key: string]: unknown;
}

/** Envelope returned by a generation route. */
export interface GenerationResponse {
  test_cases: TestCase[];
  clarification_questions?: ClarificationQuestion[];
  coverage_summary?: CoverageSummary | null;
  activity?: GenerationActivity | null;
}

/** One page of a list route.
 *
 * Generic so each caller keeps its own item type instead of falling back to
 * unknown at the call site.
 */
export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}


/** Result of parsing a pasted cURL command. */
export interface ParsedCurl {
  method?: string;
  url?: string;
  headers?: Record<string, string> | ValueRow[];
  query_params?: Record<string, unknown> | ValueRow[];
  body?: unknown;
  body_type?: RequestBodyType;
  body_fields?: RequestBodyField[];
  [key: string]: unknown;
}

/** Result of executing one saved case, including per-step detail. */
export interface ExecutionResult {
  test_case_id?: string;
  status: 'passed' | 'failed' | 'error';
  assertion_detail?: string;
  request_url?: string;
  request_method?: string;
  request_headers?: Record<string, string>;
  request_query_params?: Record<string, string>;
  request_body?: unknown;
  response_status?: number | null;
  response_headers?: Record<string, string>;
  response_body?: string | null;
  latency_ms?: number;
  manual_result?: boolean;
  failure_reason?: string;
  step_results?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** One versioned project brief or Knowledge Hub page. */
export interface BriefScope {
  id: string;
  project_id?: string;
  scope_type: 'project' | 'feature' | 'microservice';
  name: string;
  current_version_id?: string | null;
  current_version_number?: number | null;
  current_content?: string | null;
  current_version_created_at?: string | null;
  version_count?: number;
  rollup_stale?: boolean;
  current_source_snapshot?: Record<string, unknown>;
  microservice_scope_ids?: string[];
  related_feature_ids?: string[];
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

/** One immutable version of a brief scope. */
export interface BriefVersion {
  id: string;
  scope_id?: string;
  version_number: number;
  content: string;
  source_thread_id?: string | null;
  draft_event_id?: string | null;
  source_snapshot?: Record<string, unknown>;
  is_current?: boolean;
  created_at?: string;
  [key: string]: unknown;
}

/** One Markdown section that changed between two versions. */
export interface SectionDiff {
  section?: string;
  diff?: string;
  [key: string]: unknown;
}

/** One unsaved proposed page returned by the Knowledge Hub draft route. */
export interface HubDraftPage {
  scope_id: string;
  scope_name?: string;
  scope_type?: string;
  current_version_number?: number | null;
  current_content?: string;
  source_snapshot?: Record<string, unknown>;
  draft: string;
  section_diffs?: SectionDiff[];
  prior_content_retained?: boolean;
  prior_content_truncated_in_prompt?: boolean;
  provider_metadata?: Record<string, unknown>;
  prompt_messages?: Array<{ role: string; content: string }>;
  raw_response?: string;
  [key: string]: unknown;
}

/** Envelope returned when the model prepares Hub page drafts from a thread. */
export interface HubDraftResponse {
  source_thread_id: string | null;
  draft_event_id?: string | null;
  pages: HubDraftPage[];
}
