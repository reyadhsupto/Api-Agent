/**
 * Columns of the test case CSV export. Keys, order and groups mirror
 * COLUMNS in app/case_export.py; tests/test_case_export.py checks they match.
 */

export type ExportColumnGroup = 'case' | 'results' | 'more' | 'technical';

/** One exportable column. */
export interface ExportColumn {
  key: string;
  label: string;
  group: ExportColumnGroup;
  /** Part of the Report preset. */
  report: boolean;
}

export const EXPORT_GROUPS: Array<{ id: ExportColumnGroup; label: string; hint: string }> = [
  { id: 'case', label: 'Case', hint: 'What the case checks, in plain words.' },
  { id: 'results', label: 'Execution results', hint: 'Filled from the results source above.' },
  { id: 'more', label: 'More details', hint: 'Classification and traceability.' },
  { id: 'technical', label: 'Technical', hint: 'Raw request and check data as JSON, as in earlier exports.' },
];

export const EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'case_id', label: 'Case ID', group: 'case', report: true },
  { key: 'project', label: 'Project', group: 'case', report: true },
  { key: 'feature', label: 'Feature', group: 'case', report: true },
  { key: 'title', label: 'Case title', group: 'case', report: true },
  { key: 'steps', label: 'Case steps', group: 'case', report: true },
  { key: 'overview', label: 'Case overview', group: 'case', report: true },
  { key: 'test_data', label: 'Test data', group: 'case', report: true },
  { key: 'expected', label: 'Expected outcome', group: 'case', report: true },
  { key: 'actual', label: 'Actual outcome', group: 'results', report: true },
  { key: 'status', label: 'Execution status', group: 'results', report: true },
  { key: 'remarks', label: 'Remarks', group: 'results', report: true },
  { key: 'executed_by', label: 'Executed by', group: 'results', report: false },
  { key: 'executed_at', label: 'Executed at', group: 'results', report: false },
  { key: 'case_type', label: 'Case type', group: 'more', report: false },
  { key: 'requirement_refs', label: 'Requirement refs', group: 'more', report: false },
  { key: 'technique_tags', label: 'Technique tags', group: 'more', report: false },
  { key: 'source_request', label: 'Source request', group: 'more', report: false },
  { key: 'test_case_id', label: 'test_case_id', group: 'technical', report: false },
  { key: 'name', label: 'name', group: 'technical', report: false },
  { key: 'type', label: 'type', group: 'technical', report: false },
  { key: 'description', label: 'description', group: 'technical', report: false },
  { key: 'business_requirements', label: 'business_requirements', group: 'technical', report: false },
  { key: 'technique_tags_json', label: 'technique_tags_json', group: 'technical', report: false },
  { key: 'requirement_refs_json', label: 'requirement_refs_json', group: 'technical', report: false },
  { key: 'is_flow', label: 'is_flow', group: 'technical', report: false },
  { key: 'source_endpoint_id', label: 'source_endpoint_id', group: 'technical', report: false },
  { key: 'source_endpoint_name', label: 'source_endpoint_name', group: 'technical', report: false },
  { key: 'request_method', label: 'request_method', group: 'technical', report: false },
  { key: 'request_url', label: 'request_url', group: 'technical', report: false },
  { key: 'request_headers_json', label: 'request_headers_json', group: 'technical', report: false },
  { key: 'request_query_params_json', label: 'request_query_params_json', group: 'technical', report: false },
  { key: 'request_body_json', label: 'request_body_json', group: 'technical', report: false },
  { key: 'assertions_json', label: 'assertions_json', group: 'technical', report: false },
  { key: 'steps_json', label: 'steps_json', group: 'technical', report: false },
];

export const REPORT_COLUMNS = EXPORT_COLUMNS.filter((column) => column.report).map((column) => column.key);
export const ALL_COLUMNS = EXPORT_COLUMNS.map((column) => column.key);
