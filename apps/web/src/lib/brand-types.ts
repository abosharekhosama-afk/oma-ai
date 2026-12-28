export type BrandListItem = {
  id: string;
  name: string;
  status: string;
  primary_website_url: string | null;
  current_approved_profile_version_id: string | null;
  latest_scan_status: string | null;
  latest_scan_id: string | null;
  latest_profile_status: string | null;
  latest_profile_version_id: string | null;
  logo_url?: string | null;
  logo_asset_id?: string | null;
  timezone?: string;
  archived_at?: string | null;
  updated_at: string;
};

export type BrandDetail = {
  id: string;
  name: string;
  status: string;
  version: number;
  current_approved_profile_version_id: string | null;
  current_approved_strategy_id: string | null;
  /** DEC-030: true when no pointer is set and the latest approved strategy is used. */
  current_strategy_inferred?: boolean;
  /** Non-archived strategies (drafts included) — avoids "create" CTAs when one exists. */
  active_strategy_count?: number;
  website: {
    website_source_id: string;
    normalized_url: string;
    validation_status: string;
    source_revision: number;
  } | null;
  latest_scan: {
    id: string;
    status: string;
    job_run_id: string;
    connector_mode: 'FIXTURE' | 'NOT_CONFIGURED' | 'LIVE';
  } | null;
  latest_profile_status: string | null;
  latest_profile_version_id: string | null;
  next_scan_connector_mode: 'FIXTURE' | 'NOT_CONFIGURED' | 'LIVE';
  archived_at: string | null;
  logo_url?: string | null;
  logo_asset_id?: string | null;
  timezone?: string;
  access?: { role: string | null; capabilities: string[] };
  updated_at: string;
};

export type ScanDetail = {
  id: string;
  status: string;
  stalled?: boolean;
  progress_updated_at?: string | null;
  progress_percent: number;
  pages_js_rendered?: number;
  product_media_imported?: number;
  pages_fetched: number;
  pages_failed: number;
  pages_skipped: number;
  ai_availability: string;
  analysis_status?: string;
  analysis_error_code?: string | null;
  connector_mode: 'FIXTURE' | 'NOT_CONFIGURED' | 'LIVE';
  coverage: {
    required_missing?: string[];
    unknown_fields?: string[];
    failed_pages?: { url: string; reason: string }[];
    skipped_pages?: { url: string; reason: string }[];
    pages_js_rendered?: number;
    pages_js_render_attempted?: number;
    pages_js_render_failed?: number;
    scan_engine?: 'SCRAPE' | 'LEGACY_JS' | 'SMART_JS';
    extractor_version?: number | null;
    pages_refetched_extractor_upgrade?: number;
    js_render_decision_reasons?: Record<string, number>;
    js_render_budget?: number | null;
    pages_js_render_not_adopted?: number;
    js_render_errors?: string[];
    js_render_error_details?: string[];
    js_render_launch_detail?: string | null;
    js_render_mode?: string;
    product_source_counts?: Record<string, number>;
    embedded_state_products?: number;
    json_api_products?: number;
    json_api_endpoints_discovered?: number;
    json_api_endpoints_tried?: number;
    json_api_endpoints_failed?: number;
    json_api_bundles_fetched?: number;
    json_api_failures?: { url: string; reason: string }[];
    scan_max_pages?: number;
    pages_discovered?: number;
    products_discovered?: number;
    services_discovered?: number;
    products_persisted?: number;
    js_render_adopted?: number;
    stop_reason?: string;
    catalog_platform?: string | null;
    catalog_platform_products?: number;
    catalog_platform_error?: string | null;
    sitemap_urls_queued?: number;
    sitemap_documents_fetched?: number;
    urls_from_home_bootstrap?: number;
    coverage_report?: {
      discovered: number;
      scanned: number;
      unchanged: number;
      failed: number;
      deduped: number;
      skipped_robots: number;
      remaining: number;
      coverage_percent: number;
      complete: boolean;
    } | null;
    differential?: {
      added: number;
      changed: number;
      removed: number;
      unchanged: number;
    } | null;
    inventory_urls?: number;
    pages_unchanged?: number;
    frontier_remaining?: number;
    scan_stages?: Record<string, { state: string; detail?: string; count?: number }> | null;
    planned_total?: number;
    hard_deadline_ms?: number;
    watchdog?: { reason: string; finalized_at: string } | null;
  } | null;
  job_run_id: string;
  error_code: string | null;
  error_detail?: string | null;
  started_at: string | null;
  finished_at: string | null;
  profile_version_id: string | null;
  discovery_summary?: {
    pages: number;
    products: number;
    services: number;
  };
  content_outlook?: {
    catalog_items: number;
    product_names: string[];
    service_names: string[];
    estimated_organic_requests: number;
    estimated_paid_requests: number;
  };
};

export type DiscoveredPage = {
  id: string;
  url: string;
  canonical_url: string;
  title: string | null;
  reference_class: 'Fact' | 'Inference' | 'Proposal' | null;
  classification: string;
  fetch_status: string;
  http_status: number | null;
  locale_hint: string | null;
  failure_reason?: string | null;
  content_type?: string | null;
};

export type CatalogProductMedia = {
  id: string;
  role: string;
  review_status: string;
  source_url: string | null;
  sort_order: number;
  mime: string;
  name: string;
  status: string;
  view_url: string;
  stream_url: string | null;
};

export type DiscoveredProduct = {
  id: string;
  kind: string;
  reference_class: 'Fact' | 'Inference' | 'Proposal' | null;
  name: string;
  description: string | null;
  category: string | null;
  sku_public: string | null;
  price_amount: string | null;
  price_currency: string | null;
  availability: string | null;
  source_page_id: string | null;
  parent_product_id: string | null;
  compare_at_price?: string | null;
  source_url?: string | null;
  variant_count?: number | null;
  attributes?: Array<{ label: string; value: string }>;
  /** PLATFORM_API | JSON_LD | MICRODATA | OPEN_GRAPH | DOM_DETAIL */
  extraction_source?: string | null;
  confidence?: number | null;
  media?: CatalogProductMedia[];
  quality?: {
    classification: 'PRODUCT' | 'SERVICE' | 'STORE_LOCATION' | 'INCOMPLETE_PRODUCT';
    complete: boolean;
    missing_fields: string[];
  };
};

/** Whole-scan catalog coverage returned with the first products page. */
export type CatalogCoverageSummary = {
  total: number;
  products: number;
  services: number;
  with_media: number;
  with_description: number;
  with_price: number;
  with_category: number;
  with_availability: number;
  scan_media_total: number;
  incomplete_products?: number;
  store_locations?: number;
  activity_mismatch?: {
    detected: true;
    brand_family: string | null;
    extracted_family: string | null;
  } | null;
};

export type ProductsPage = Paginated<DiscoveredProduct> & { summary?: CatalogCoverageSummary };

export type EvidenceItem = {
  id: string;
  source_url: string;
  canonical_url: string;
  page_title: string | null;
  fetched_at: string;
  excerpt_text: string;
  content_hash: string;
  reference_class: 'Fact' | 'Inference' | 'Proposal' | null;
  extraction_method: string;
  scan_attempt_id: string;
  discovered_page_id: string | null;
  connector_mode?: 'FIXTURE' | 'NOT_CONFIGURED' | 'LIVE';
};

export type InsightItem = {
  id: string;
  field_key: string;
  info_state: string;
  reference_class: 'Fact' | 'Inference' | 'Proposal' | null;
  review_status: string;
  discovery_tier: string;
  evidence_id: string | null;
  text_value: string | null;
  value_json: unknown;
  row_version: number;
  confidence?: number | null;
  created_by?: string;
};

export type ProfileDetail = {
  id: string;
  status: string;
  row_version: number;
  scan_attempt_id: string | null;
  ai_availability: string;
  analysis_status?: string;
  sections: Record<string, unknown>;
  identity_completeness?: {
    sections: Record<string, boolean>;
    filled_count: number;
    total_count: number;
    percent: number;
    narrative_ready: boolean;
  };
  insights: InsightItem[];
  coverage_snapshot: Record<string, unknown> | null;
  eligibility: {
    approvable: boolean;
    blocking_reasons: string[];
    blocking_details?: Array<{ code: string; field_keys: string[] }>;
  };
  review_history?: Array<{
    id: string;
    kind: string;
    action: string;
    created_at: string;
  }>;
  created_at: string;
  approved_at: string | null;
};

export type Paginated<T> = {
  data: T[];
  page: { next_cursor: string | null; limit: number };
};
