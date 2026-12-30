"""
Minimal Pydantic schemas for API validation.

Accepts:
    None.

Returns:
    Pydantic model classes.
"""

from pydantic import BaseModel, Field
from typing import Any, Literal, Optional


class AuthLoginRequest(BaseModel):
    """Credentials for the configured local account."""

    username: str
    password: str


class AuthRefreshRequest(BaseModel):
    """Opaque refresh credential to rotate or revoke."""

    refresh_token: str


class CurlParseRequest(BaseModel):
    curl: str


class CollectionGenerationEligibilityRequest(BaseModel):
    """Set generation eligibility for every saved request in one collection."""

    enabled: bool


class TestCaseGenerateRequest(BaseModel):
    parsed_curl: Optional[dict] = None
    endpoint_ids: list[str] = Field(default_factory=list)
    endpoints: list[dict] = Field(default_factory=list)
    business_requirements: Optional[str] = None
    project_id: Optional[str] = None
    source_endpoint_id: Optional[str] = None
    example_test_case_ids: list[str] = Field(default_factory=list)
    mode: Literal["Single", "General"] = "Single"
    case_collection_id: Optional[str] = None
    case_collection_name: Optional[str] = None
    # Test case collection (a ``test-case-collections`` record) that receives
    # generated Single cases. General cases use ``case_collection_*`` instead.
    test_collection_id: Optional[str] = Field(default=None, max_length=200)
    project_chat_thread_id: Optional[str] = None
    project_chat_brief: Optional[str] = None
    project_brief_scope_ids: list[str] = Field(default_factory=list)
    knowledge_coverage: Literal["changed", "full"] = "changed"


class GenerationFollowUpRequest(BaseModel):
    """Answers to clarification questions from a prior generation activity."""

    source_activity_id: str
    answers: dict[str, str] = Field(default_factory=dict)


class KnowledgeProposalDecision(BaseModel):
    """Review decision for one proposed fact operation."""

    proposal_id: str
    decision: Literal["approve", "reject"]
    scope_id: Optional[str] = None
    status: Literal["confirmed", "assumed", "needs-clarification"] = "confirmed"


class ProjectKnowledgeSubmissionRequest(BaseModel):
    """User-authored text submitted for fact extraction and review."""

    content: str
    source_name: str = "Pasted context"
    scope_id: Optional[str] = None
    question_id: Optional[str] = None


class ProjectKnowledgeReviewRequest(BaseModel):
    """Apply explicit decisions to proposed fact operations."""

    decisions: list[KnowledgeProposalDecision] = Field(default_factory=list)


class ProjectKnowledgeQuestionAnswerRequest(BaseModel):
    """Submit an answer as a new source for an open knowledge question."""

    answer: str


class ManualTestResultRequest(BaseModel):
    """A tester-recorded outcome for a requirements-only general case."""

    status: Literal["passed", "failed"]
    failure_reason: str = Field(default="", max_length=2000)
    note: str = ""  # Backward compatibility with earlier manual-result clients.


class RunResultRequest(BaseModel):
    """A tester verdict for one or more cases in an execution run."""

    case_ids: list[str] = Field(min_length=1, max_length=2000)
    status: Literal["passed", "failed", "blocked", "skipped"]
    failure_reason: str = Field(default="", max_length=2000)
    remarks: str = Field(default="", max_length=4000)


class RunLifecycleRequest(BaseModel):
    """Pause, resume, complete, or reopen an execution run.

    Pausing needs a reason. Completing needs one while cases are still not
    executed. Resuming and reopening take an optional note.
    """

    action: Literal["pause", "resume", "complete", "reopen"]
    category: str = Field(default="", max_length=80)
    reason: str = Field(default="", max_length=2000)


class RunAddCasesRequest(BaseModel):
    """Add saved test cases to a run that has already started.

    ``source`` names where the cases were picked from, for example
    "Suite: Refunds", and is kept in the run's activity.
    """

    case_ids: list[str] = Field(min_length=1, max_length=5000)
    source: str = Field(default="", max_length=200)


BugSeverity = Literal["Blocker", "Critical", "Major", "Minor"]
BugPriority = Literal["Critical", "High", "Medium", "Low"]
BugStatus = Literal["Open", "In Progress", "Fixed", "Ready for retest", "Closed", "Reopened", "Won't fix", "Duplicate"]


class BugCreateRequest(BaseModel):
    """A new bug report, optionally linked to cases and to the run it was found in."""

    title: str = Field(min_length=1, max_length=300)
    description: str = Field(default="", max_length=8000)
    steps_to_reproduce: str = Field(default="", max_length=8000)
    expected_result: str = Field(default="", max_length=4000)
    actual_result: str = Field(default="", max_length=4000)
    environment: str = Field(default="", max_length=500)
    severity: BugSeverity = "Major"
    priority: BugPriority = "Medium"
    assignee: str = Field(default="", max_length=120)
    case_ids: list[str] = Field(default_factory=list, max_length=5000)
    run_id: str | None = Field(default=None, max_length=120)
    run_name: str | None = Field(default=None, max_length=300)


class BugUpdateRequest(BaseModel):
    """Changes to a bug. Only the fields sent are changed; each change is kept in its history.

    Closing, Won't fix, Duplicate, and Reopened need a ``note``.
    """

    title: str | None = Field(default=None, min_length=1, max_length=300)
    description: str | None = Field(default=None, max_length=8000)
    steps_to_reproduce: str | None = Field(default=None, max_length=8000)
    expected_result: str | None = Field(default=None, max_length=4000)
    actual_result: str | None = Field(default=None, max_length=4000)
    environment: str | None = Field(default=None, max_length=500)
    severity: BugSeverity | None = None
    priority: BugPriority | None = None
    assignee: str | None = Field(default=None, max_length=120)
    case_ids: list[str] | None = Field(default=None, max_length=5000)
    status: BugStatus | None = None
    note: str = Field(default="", max_length=4000)
    duplicate_of: str | None = Field(default=None, max_length=120)


class BugCommentRequest(BaseModel):
    """A comment on a bug."""

    text: str = Field(min_length=1, max_length=4000)


class ProjectChatThreadRequest(BaseModel):
    """Create or edit a project chat thread."""

    title: str = "New project chat"
    model: Optional[str] = None
    feature_brief: Optional[str] = None
    context_summary: Optional[str] = None
    archived: Optional[bool] = None


class ProjectChatMessageRequest(BaseModel):
    """A user message to send in a persistent project chat."""

    content: str


class ProjectBriefScopeRequest(BaseModel):
    """Create a named project overview, feature, or microservice brief scope."""

    scope_type: Literal["project", "feature", "microservice"]
    name: str


class ProjectBriefVersionRequest(BaseModel):
    """Save an explicitly reviewed immutable version of a project brief."""

    content: str
    source_thread_id: Optional[str] = None


class ProjectBriefDraftRequest(BaseModel):
    """Request an unsaved brief draft from a project chat transcript."""

    scope_id: Optional[str] = None
    create_scope_type: Optional[Literal["feature", "microservice"]] = None
    create_scope_name: Optional[str] = None


class KnowledgeHubDraftRequest(BaseModel):
    """Choose one or more Hub pages to update from a reviewed chat thread."""

    scope_ids: list[str] = Field(min_length=1)


class KnowledgeHubFeatureServicesRequest(BaseModel):
    """Set reusable microservice pages associated with one feature."""

    microservice_scope_ids: list[str] = Field(default_factory=list)


class KnowledgeHubPageVersionInput(BaseModel):
    """One user-reviewed page version in an atomic Hub update."""

    scope_id: str
    content: str
    source_snapshot: dict = Field(default_factory=dict)


class KnowledgeHubVersionCompareRequest(BaseModel):
    """Choose two versions of one project page to compare."""

    from_version_id: str
    to_version_id: str


class KnowledgeHubUpdateRequest(BaseModel):
    """Save reviewed versions for several Hub pages as one operation."""

    source_thread_id: Optional[str] = None
    draft_event_id: Optional[str] = None
    pages: list[KnowledgeHubPageVersionInput] = Field(min_length=1)


class ProjectKnowledgeEntryRequest(BaseModel):
    """Create or update a project-scoped knowledge entry."""

    id: Optional[str] = None
    title: str
    category: str = "Product knowledge"
    content: str
    source_name: str = "User authored"
    approved: bool = True
    retired: bool = False


class FlowGenerateRequest(BaseModel):
    endpoints: list[dict] = Field(default_factory=list)
    endpoint_ids: list[str] = Field(default_factory=list)
    business_requirements: Optional[str] = None
    project_id: Optional[str] = None
    example_test_case_ids: list[str] = Field(default_factory=list)
    # Accepted for older clients; flow generation now lets the model determine output size.
    scenario_count: Optional[int] = None
    # Test case collection (a ``test-case-collections`` record) that receives the flows.
    test_collection_id: Optional[str] = Field(default=None, max_length=200)
    project_chat_thread_id: Optional[str] = None
    project_chat_brief: Optional[str] = None
    project_brief_scope_ids: list[str] = Field(default_factory=list)
    knowledge_coverage: Literal["changed", "full"] = "changed"


class TestCaseGenerationJobRequest(BaseModel):
    """Envelope for a durable, project-scoped background generation job."""

    mode: Literal["Single", "General", "Flow", "Revision", "FollowUp"]
    payload: dict


class TestCaseBulkDeleteRequest(BaseModel):
    """Saved test-case IDs to delete together after explicit confirmation."""

    test_case_ids: list[str] = Field(min_length=1)


class TestCaseRevisionRequest(BaseModel):
    """Inputs for generating a complete new release revision from saved cases."""

    source_activity_id: str
    baseline_case_ids: list[str] = Field(default_factory=list)
    release_label: str
    release_notes: str = ""
    endpoint_ids: list[str] = Field(default_factory=list)
    keep_unchanged_case_ids: list[str] = Field(default_factory=list)
    new_general_case_collection_id: Optional[str] = None
    project_chat_thread_id: Optional[str] = None
    project_chat_brief: Optional[str] = None
    project_brief_scope_ids: list[str] = Field(default_factory=list)
    knowledge_coverage: Literal["changed", "full"] = "changed"


class ContractPreviewRequest(BaseModel):
    """Source text or anonymous URL used to preview imported API requests.

    Attributes:
        source_type: Whether content is pasted/uploaded text or a public URL.
        content: Source document, prose, or URL.
        source_name: Friendly source label shown in review.
        format_hint: Optional parser selection; auto-detect by default.
        base_url: Optional override for relative operation URLs.
        source_id: Existing source ID used to retain identity on re-preview.
    """

    source_type: Literal["text", "url"]
    content: str
    source_name: str = ""
    format_hint: Literal["auto", "openapi", "postman", "text"] = "auto"
    base_url: str = ""
    source_id: Optional[str] = None


class CaseExportRequest(BaseModel):
    """Cases, columns and results source for a CSV export.

    Attributes:
        case_ids: Cases to export in this order; None exports every case.
        columns: Column keys from ``app.case_export.COLUMNS``.
        results: ``none`` leaves results out; ``latest`` uses each case's
            newest result; ``run`` uses the results of ``run_id``.
        run_id: Test run whose results are exported when ``results`` is ``run``.
    """

    case_ids: list[str] | None = Field(default=None, max_length=20000)
    columns: list[str] = Field(default_factory=list, max_length=200)
    results: Literal["none", "latest", "run"] = "none"
    run_id: str | None = Field(default=None, max_length=120)


class CollectionRunCreate(BaseModel):
    """A finished collection run from the API Workspace runner, to keep in history."""

    collection_id: Optional[str] = Field(default=None, max_length=200)
    folder_id: Optional[str] = Field(default=None, max_length=200)
    name: str = Field(min_length=1, max_length=300)
    status: Literal["completed", "stopped", "failed"]
    message: str = Field(default="", max_length=2000)
    started_at: str = Field(min_length=1, max_length=64)
    finished_at: str = Field(min_length=1, max_length=64)
    duration_ms: float = Field(default=0, ge=0)
    summary: dict[str, Any] = Field(default_factory=dict)
    config: dict[str, Any] = Field(default_factory=dict)
    results: list[dict[str, Any]] = Field(default_factory=list, max_length=5000)


class ContractImportRequest(BaseModel):
    """Reviewed requests and destination collection for an atomic import.

    Attributes:
        collection_id: Project collection receiving the requests.
        endpoints: Reviewed endpoint records selected for persistence.
        variables: Source collection variables; only keys the destination
            collection lacks are added.
        collection_auth: Source collection auth, applied only while the
            destination collection has none.
        collection_scripts: Source collection scripts (``pre_request`` and
            ``post_response``), applied only while the destination has none.
    """

    collection_id: str
    endpoints: list[dict] = Field(default_factory=list)
    variables: list[dict] = Field(default_factory=list)
    collection_auth: dict | None = None
    collection_scripts: dict | None = None


class FlowDiscoveryRequest(BaseModel):
    """Source contract identifier used to recalculate dependency candidates.

    Attributes:
        source_id: Stable identifier shared by imported contract requests.
    """

    source_id: str


class DiscoveredFlowGenerateRequest(BaseModel):
    """Selected dependency paths and optional business context for LLM generation.

    Attributes:
        source_id: Stable identifier shared by imported contract requests.
        candidate_ids: Ranked dependency paths selected by the user.
        business_requirements: Optional domain context for scenario generation.
        test_collection_id: Optional test case collection that receives the flows.
    """

    source_id: str
    candidate_ids: list[str] = Field(default_factory=list)
    business_requirements: Optional[str] = None
    test_collection_id: Optional[str] = Field(default=None, max_length=200)
    project_brief_scope_ids: list[str] = Field(default_factory=list)
    project_chat_thread_id: Optional[str] = None
    knowledge_coverage: Literal["changed", "full"] = "changed"


class ApiRequest(BaseModel):
    method: str = "GET"
    url: str
    headers: dict[str, str] = Field(default_factory=dict)
    query_params: dict[str, Any] = Field(default_factory=dict)
    body: Optional[str | dict | list] = None
    body_type: Optional[Literal["json", "text", "xml", "urlencoded", "multipart"]] = None
    body_fields: list[dict[str, Any]] = Field(default_factory=list)
    timeout_seconds: int = Field(default=60, ge=1, le=120)
    project_id: Optional[str] = None
    collection_id: Optional[str] = None


class HttpAssertionExecutionRequest(BaseModel):
    """One temporary HTTP request and the assertions to evaluate on its response."""

    request: ApiRequest
    assertions: list[dict] = Field(default_factory=list)


class TestCase(BaseModel):
    id: str
    type: Literal["positive", "negative", "edge", "race"]
    name: str
    description: str
    request: dict
    expected_status: Optional[int] = None
    expected_body_contains: Optional[str] = None


class ExecutionRequest(BaseModel):
    test_case_id: str
    base_url: str = ""


class ExecutionResult(BaseModel):
    test_case_id: str
    status: Literal["passed", "failed", "error"]
    request_url: str
    request_method: str
    request_headers: dict
    request_body: Optional[dict | str]
    response_status: Optional[int]
    response_headers: dict
    response_body: Optional[str]
    response_body_truncated: bool = False
    latency_ms: float
    assertion_detail: str
