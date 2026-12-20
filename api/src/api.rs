use crate::{
    ApiDoc, ApiError, Event, Indexer, ProposalDetail, ProposalListParams, ProposalSummary,
    VoteRecord,
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use serde_json::json;
use std::sync::{Arc, RwLock};
use utoipa::OpenApi as _;

#[derive(Clone)]
pub struct AppState {
    pub indexer: Arc<RwLock<Indexer>>,
}

// ---------------------------------------------------------------------------
// Error mapping helpers
// ---------------------------------------------------------------------------

/// Canonical error envelope returned by every error path in this API.
///
/// Shape: `{ "error": { "code": "...", "message": "...", "details": [] } }`
fn error_response(
    status: StatusCode,
    code: &str,
    message: &str,
) -> (StatusCode, Json<serde_json::Value>) {
    (
        status,
        Json(json!({
            "error": {
                "code": code,
                "message": message,
                "details": []
            }
        })),
    )
}

/// Map a well-known `ApiError` code string to the appropriate HTTP status and
/// return the full error envelope.
pub fn map_api_error(e: ApiError) -> (StatusCode, Json<serde_json::Value>) {
    let status = match e.code.as_str() {
        // 404 — resource not found
        "ProposalNotFound" | "NotFound" => StatusCode::NOT_FOUND,
        // 400 — caller supplied invalid input
        "InvalidQuorum"
        | "InvalidDuration"
        | "InvalidTitle"
        | "InvalidDescription"
        | "InvalidAmount"
        | "InvalidDurationRange"
        | "BadRequest" => StatusCode::BAD_REQUEST,
        // 403 — access / authorisation denied
        "NotAdmin" | "AdminVoteRestricted" | "Forbidden" => StatusCode::FORBIDDEN,
        // 401 — not authenticated
        "Unauthorized" | "Unauthenticated" => StatusCode::UNAUTHORIZED,
        // 429 — rate limiting
        "ProposalCooldown" | "RateLimited" => StatusCode::TOO_MANY_REQUESTS,
        // everything else is an internal error
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };

    error_response(status, &e.code, &e.message)
}

/// Convenience constructor for a 404 "not found" envelope.
fn not_found(resource: &str, id: impl std::fmt::Display) -> (StatusCode, Json<serde_json::Value>) {
    error_response(
        StatusCode::NOT_FOUND,
        "NOT_FOUND",
        &format!("{} {} not found", resource, id),
    )
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

/// List all proposals with optional state filter and pagination.
#[utoipa::path(
    get,
    path = "/proposals",
    params(ProposalListParams),
    responses(
        (status = 200, description = "List of proposals", body = Vec<ProposalSummary>)
    )
)]
pub async fn list_proposals(
    State(state): State<AppState>,
    Query(params): Query<ProposalListParams>,
) -> Json<Vec<ProposalSummary>> {
    let offset = params.offset.unwrap_or(0);
    let limit = params.limit.unwrap_or(50).min(50);
    let state_filter = params.state.clone();
    let indexer = state.indexer.read().unwrap();
    Json(indexer.list_proposals(state_filter, offset, limit))
}

/// Query parameters for the proposal search endpoint.
#[derive(Debug, Clone, Deserialize, utoipa::IntoParams)]
pub struct ProposalSearchParams {
    /// Free-text query matched against proposal title and description.
    pub q: String,
    /// Maximum number of results to return (default 20, capped at 50).
    pub limit: Option<usize>,
}

/// Search proposals by title/description using the indexer's search index.
///
/// Results are ranked by recency (newest first). Empty or deleted proposals
/// are excluded from the result set.
#[utoipa::path(
    get,
    path = "/proposals/search",
    params(ProposalSearchParams),
    responses(
        (status = 200, description = "Ranked list of matching proposals", body = Vec<ProposalSummary>),
        (status = 400, description = "Invalid search query", body = ApiError)
    )
)]
pub async fn search_proposals(
    State(state): State<AppState>,
    Query(params): Query<ProposalSearchParams>,
) -> Result<Json<Vec<ProposalSummary>>, (StatusCode, Json<serde_json::Value>)> {
    let query = params.q.trim();
    if query.is_empty() {
        return Err(error_response(
            StatusCode::BAD_REQUEST,
            "InvalidQuery",
            "Search query must not be empty",
        ));
    }
    if query.chars().count() > 200 {
        return Err(error_response(
            StatusCode::BAD_REQUEST,
            "InvalidQuery",
            "Search query must be at most 200 characters",
        ));
    }

    let limit = params.limit.unwrap_or(20).clamp(1, 50);
    let indexer = state.indexer.read().unwrap();
    let mut results = indexer.search_proposals(query);

    // Exclude empty or deleted proposals.
    results.retain(|p| {
        !p.deleted
            && !p.title.trim().is_empty()
            && !p.description.trim().is_empty()
    });

    // Rank by recency: newest proposals first.
    results.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
    results.truncate(limit);

    Ok(Json(results))
}

/// Get a single proposal by ID.
#[utoipa::path(
    get,
    path = "/proposals/{id}",
    params(
        ("id" = u64, Path, description = "Proposal ID")
    ),
    responses(
        (status = 200, description = "Proposal detail", body = ProposalDetail),
        (status = 404, description = "Proposal not found", body = ApiError)
    )
)]
pub async fn get_proposal(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Result<Json<ProposalDetail>, (StatusCode, Json<serde_json::Value>)> {
    let indexer = state.indexer.read().unwrap();
    match indexer.get_proposal(id) {
        Some(proposal) => Ok(Json(proposal)),
        None => Err(not_found("Proposal", id)),
    }
}

/// Get all votes for a given proposal.
#[utoipa::path(
    get,
    path = "/proposals/{id}/votes",
    params(
        ("id" = u64, Path, description = "Proposal ID")
    ),
    responses(
        (status = 200, description = "List of votes", body = Vec<VoteRecord>),
        (status = 404, description = "Proposal not found", body = ApiError)
    )
)]
pub async fn get_proposal_votes(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Result<Json<Vec<VoteRecord>>, (StatusCode, Json<serde_json::Value>)> {
    let indexer = state.indexer.read().unwrap();
    if indexer.get_proposal(id).is_none() {
        return Err(not_found("Proposal", id));
    }
    Ok(Json(indexer.get_proposal_votes(id)))
}

/// Get all votes cast by a specific voter address.
#[utoipa::path(
    get,
    path = "/voters/{address}/votes",
    params(
        ("address" = String, Path, description = "Stellar address of the voter")
    ),
    responses(
        (status = 200, description = "List of vote records", body = Vec<VoteRecord>)
    )
)]
pub async fn get_voter_votes(
    State(state): State<AppState>,
    Path(address): Path<String>,
) -> Json<Vec<VoteRecord>> {
    let indexer = state.indexer.read().unwrap();
    Json(indexer.get_voter_votes(&address))
}

pub async fn ingest_event(
    State(state): State<AppState>,
    Json(event): Json<Event>,
) -> impl IntoResponse {
    let mut indexer = state.indexer.write().unwrap();
    indexer.ingest(event);
    StatusCode::NO_CONTENT
}

/// Serve the OpenAPI JSON spec.
#[utoipa::path(
    get,
    path = "/openapi.json",
    responses(
        (status = 200, description = "OpenAPI spec")
    )
)]
pub async fn openapi_json() -> Json<utoipa::openapi::OpenApi> {
    Json(ApiDoc::openapi())
}

/// Build the axum router with all API routes registered.
///
/// Note: `/proposals/search` is registered before `/proposals/{id}` so that
/// the static segment takes precedence over the path parameter.
pub fn router(state: AppState) -> axum::Router {
    use axum::routing::get;

    axum::Router::new()
        .route("/proposals", get(list_proposals))
        .route("/proposals/search", get(search_proposals))
        .route("/proposals/{id}", get(get_proposal))
        .route("/proposals/{id}/votes", get(get_proposal_votes))
        .route("/voters/{address}/votes", get(get_voter_votes))
        .route("/events", axum::routing::post(ingest_event))
        .route("/openapi.json", get(openapi_json))
        .with_state(state)
}
