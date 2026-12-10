PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY,
    club_id INTEGER NOT NULL DEFAULT 1 CHECK (club_id = 1),
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0),
    department_id INTEGER,
    role TEXT NOT NULL CHECK (role IN ('president', 'department_admin', 'member')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    wechat_open_id TEXT UNIQUE,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS member_invitations (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    issued_by INTEGER NOT NULL REFERENCES members(id),
    code_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    revoked_at INTEGER,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS member_invitations_member_idx
ON member_invitations(member_id);

CREATE TABLE IF NOT EXISTS admin_credentials (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_sessions (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES admin_credentials(id),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS departments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    recruitment_requirements TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS member_profiles (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    skills TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    student_number TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY,
    lookup_hash TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    contact TEXT NOT NULL,
    introduction TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','interviewed','accepted','rejected')),
    interview_note TEXT NOT NULL DEFAULT '',
    screened_department_ids TEXT NOT NULL DEFAULT '',
    member_id INTEGER UNIQUE REFERENCES members(id),
    department_id INTEGER REFERENCES departments(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS activities (
    id INTEGER PRIMARY KEY,
    organizer_id INTEGER NOT NULL REFERENCES members(id),
    department_id INTEGER REFERENCES departments(id),
    title TEXT NOT NULL,
    location TEXT NOT NULL,
    start_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL CHECK (end_at > start_at),
    check_in_start INTEGER NOT NULL,
    check_in_end INTEGER NOT NULL CHECK (check_in_end > check_in_start),
    budget_cents INTEGER NOT NULL DEFAULT 0 CHECK (budget_cents >= 0),
    plan TEXT NOT NULL DEFAULT '',
    expected_attendees INTEGER NOT NULL DEFAULT 1 CHECK (expected_attendees > 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    check_in_hash TEXT UNIQUE,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY,
    activity_id INTEGER NOT NULL REFERENCES activities(id),
    member_id INTEGER NOT NULL REFERENCES members(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(activity_id, member_id)
);

CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY,
    creator_id INTEGER NOT NULL REFERENCES members(id),
    assignee_id INTEGER NOT NULL REFERENCES members(id),
    department_id INTEGER REFERENCES departments(id),
    activity_id INTEGER REFERENCES activities(id),
    title TEXT NOT NULL,
    requirements TEXT NOT NULL,
    deadline INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','doing','review','done','rejected')),
    submission TEXT NOT NULL DEFAULT '',
    review_note TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    message TEXT NOT NULL,
    read_at TEXT,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS member_sessions (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES members(id),
    activity_id INTEGER REFERENCES activities(id),
    folder_id INTEGER REFERENCES document_folders(id),
    is_template INTEGER NOT NULL DEFAULT 0 CHECK (is_template IN (0, 1)),
    department_id INTEGER REFERENCES departments(id),
    approval_status TEXT NOT NULL DEFAULT 'pending',
    review_note TEXT NOT NULL DEFAULT '',
    reviewed_by INTEGER REFERENCES members(id),
    deleted_at TEXT,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    access TEXT NOT NULL CHECK (access IN ('members','admins')),
    storage_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS document_folders (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES members(id),
    parent_id INTEGER REFERENCES document_folders(id),
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS document_folders_path_idx
ON document_folders(category, COALESCE(parent_id, 0), name, owner_id);

CREATE TABLE IF NOT EXISTS club_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    achievements TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    quantity INTEGER NOT NULL CHECK (quantity >= 0),
    location TEXT NOT NULL DEFAULT '',
    stocked_at TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS loans (
    id INTEGER PRIMARY KEY,
    resource_id INTEGER NOT NULL REFERENCES inventory(id),
    member_id INTEGER NOT NULL REFERENCES members(id),
    department_id INTEGER REFERENCES departments(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    purpose TEXT NOT NULL,
    return_deadline INTEGER,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','returned')),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reimbursements (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    department_id INTEGER REFERENCES departments(id),
    activity_id INTEGER REFERENCES activities(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    purpose TEXT NOT NULL,
    expense_start_date TEXT NOT NULL DEFAULT '',
    expense_end_date TEXT NOT NULL DEFAULT '',
    reference_no TEXT NOT NULL DEFAULT '',
    review_note TEXT NOT NULL DEFAULT '',
    reviewed_by INTEGER REFERENCES members(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','paid')),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reimbursement_reviewers (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    granted_by INTEGER NOT NULL REFERENCES members(id),
    enabled INTEGER NOT NULL DEFAULT 1,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reimbursement_files (
    id INTEGER PRIMARY KEY,
    reimbursement_id INTEGER NOT NULL REFERENCES reimbursements(id),
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    content BLOB NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory_disposals (
    id INTEGER PRIMARY KEY,
    resource_id INTEGER NOT NULL REFERENCES inventory(id),
    operator_id INTEGER NOT NULL REFERENCES members(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    reason TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS polls (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('time','opinion')),
    choices_json TEXT NOT NULL,
    ends_at INTEGER NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS poll_votes (
    id INTEGER PRIMARY KEY,
    poll_id INTEGER NOT NULL REFERENCES polls(id),
    voter_key TEXT NOT NULL,
    choice INTEGER NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(poll_id,voter_key)
);

CREATE TABLE IF NOT EXISTS handovers (
    id INTEGER PRIMARY KEY,
    from_member_id INTEGER NOT NULL REFERENCES members(id),
    to_member_id INTEGER NOT NULL REFERENCES members(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS recruitment_fields (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    fields_json TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY,
    application_id INTEGER UNIQUE REFERENCES applications(id),
    task_id INTEGER UNIQUE REFERENCES tasks(id),
    reimbursement_id INTEGER UNIQUE REFERENCES reimbursements(id),
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    content BLOB NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((application_id IS NOT NULL) + (task_id IS NOT NULL) + (reimbursement_id IS NOT NULL) = 1)
);

CREATE TABLE IF NOT EXISTS loan_files (
    id INTEGER PRIMARY KEY,
    loan_id INTEGER NOT NULL REFERENCES loans(id),
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    content BLOB NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS department_handovers (
    id INTEGER PRIMARY KEY,
    department_id INTEGER NOT NULL REFERENCES departments(id),
    from_member_id INTEGER NOT NULL REFERENCES members(id),
    to_member_id INTEGER NOT NULL REFERENCES members(id),
    operator_id INTEGER NOT NULL REFERENCES members(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS recruitment_site (
    id INTEGER PRIMARY KEY CHECK(id=1),
    settings_json TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS recruitment_departments (
    id INTEGER PRIMARY KEY REFERENCES departments(id),
    introduction TEXT NOT NULL,
    highlights TEXT NOT NULL DEFAULT '',
    style TEXT NOT NULL DEFAULT 'cards',
    published INTEGER NOT NULL DEFAULT 0,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS recruitment_albums (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('team','activity')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    activity_id INTEGER REFERENCES activities(id),
    style TEXT NOT NULL DEFAULT 'carousel',
    published INTEGER NOT NULL DEFAULT 0,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS recruitment_photos (
    id INTEGER PRIMARY KEY,
    album_id INTEGER NOT NULL REFERENCES recruitment_albums(id),
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    content BLOB NOT NULL,
    caption TEXT NOT NULL DEFAULT '',
    hidden INTEGER NOT NULL DEFAULT 0,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS application_answers (
    id INTEGER PRIMARY KEY REFERENCES applications(id),
    answers_json TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS specialist_roles (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    specialty TEXT NOT NULL CHECK (specialty IN ('finance','assets')),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS roster_details (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    roster_id TEXT UNIQUE,
    college TEXT NOT NULL DEFAULT '',
    major TEXT NOT NULL DEFAULT '',
    duty TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS notification_context (
    id INTEGER PRIMARY KEY REFERENCES notifications(id),
    target_type TEXT NOT NULL CHECK (target_type IN ('tasks','activities','applications','loans','reimbursements')),
    target_id INTEGER NOT NULL,
    dedupe_key TEXT UNIQUE,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS member_credentials (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
    id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id),
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(document_id, chunk_index)
);

CREATE TABLE IF NOT EXISTS model_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    base_url TEXT NOT NULL,
    model_name TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS retrieval_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 1,
    embedding_base_url TEXT NOT NULL,
    embedding_model TEXT NOT NULL,
    embedding_key TEXT NOT NULL DEFAULT '',
    rerank_url TEXT NOT NULL,
    rerank_model TEXT NOT NULL,
    rerank_key TEXT NOT NULL DEFAULT '',
    candidate_count INTEGER NOT NULL DEFAULT 20,
    final_count INTEGER NOT NULL DEFAULT 5,
    min_rerank_score REAL NOT NULL DEFAULT 0,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS knowledge_vectors (
    id INTEGER PRIMARY KEY,
    chunk_id INTEGER NOT NULL REFERENCES knowledge_chunks(id) ON DELETE CASCADE,
    model_signature TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    dimensions INTEGER NOT NULL,
    vector_json TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(chunk_id, model_signature)
);

CREATE TABLE IF NOT EXISTS activity_plan_versions (
    id INTEGER PRIMARY KEY,
    activity_id INTEGER NOT NULL REFERENCES activities(id),
    document_id INTEGER NOT NULL UNIQUE REFERENCES documents(id),
    version_number INTEGER NOT NULL,
    base_version_id INTEGER REFERENCES activity_plan_versions(id),
    uploaded_by INTEGER NOT NULL REFERENCES members(id),
    revision_note TEXT NOT NULL,
    text_content TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(activity_id, version_number)
);

CREATE TABLE IF NOT EXISTS activity_plan_comments (
    id INTEGER PRIMARY KEY,
    version_id INTEGER NOT NULL REFERENCES activity_plan_versions(id),
    parent_id INTEGER REFERENCES activity_plan_comments(id),
    author_id INTEGER NOT NULL REFERENCES members(id),
    content TEXT NOT NULL,
    start_offset INTEGER,
    end_offset INTEGER,
    quote TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
    resolved_by INTEGER REFERENCES members(id),
    file_name TEXT,
    storage_key TEXT UNIQUE,
    content_type TEXT,
    size INTEGER,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS activity_plan_comments_version_idx ON activity_plan_comments(version_id, id);

CREATE TABLE IF NOT EXISTS loan_return_submissions (
    id INTEGER PRIMARY KEY,
    submitted_by INTEGER NOT NULL REFERENCES members(id),
    note TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS loan_returns (
    id INTEGER PRIMARY KEY,
    submission_id INTEGER NOT NULL REFERENCES loan_return_submissions(id),
    loan_id INTEGER NOT NULL REFERENCES loans(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    reviewed_by INTEGER REFERENCES members(id),
    review_note TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS loan_returns_pending_idx ON loan_returns(loan_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS loan_return_files (
    id INTEGER PRIMARY KEY,
    submission_id INTEGER NOT NULL REFERENCES loan_return_submissions(id),
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    content BLOB NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS plan_version_deletions (
    id INTEGER PRIMARY KEY,
    version_id INTEGER NOT NULL UNIQUE REFERENCES activity_plan_versions(id),
    deleted_by INTEGER NOT NULL REFERENCES members(id),
    reason TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS task_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES members(id),
    title TEXT NOT NULL,
    requirements TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '我的分工',
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT '✦',
    color TEXT NOT NULL DEFAULT 'violet',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS task_presets_owner_idx ON task_presets(owner_id,id);

CREATE TABLE IF NOT EXISTS task_preset_libraries (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL UNIQUE REFERENCES members(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS plan_ai_reviews (
    id INTEGER PRIMARY KEY,
    version_id INTEGER NOT NULL REFERENCES activity_plan_versions(id),
    requested_by INTEGER NOT NULL REFERENCES members(id),
    model_name TEXT NOT NULL,
    report TEXT NOT NULL,
    prompt TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS activity_check_in_settings (
    id INTEGER PRIMARY KEY REFERENCES activities(id),
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    radius_meters INTEGER NOT NULL DEFAULT 500,
    place_name TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS task_reminder_actions (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    operator_id INTEGER NOT NULL REFERENCES members(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wechat_notification_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    app_id TEXT NOT NULL,
    app_secret TEXT NOT NULL,
    template_id TEXT NOT NULL,
    fields_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS wechat_subscriptions (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    template_id TEXT NOT NULL,
    credits INTEGER NOT NULL DEFAULT 0,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(member_id,template_id)
);
CREATE TABLE IF NOT EXISTS wechat_message_jobs (
    id INTEGER PRIMARY KEY,
    notification_id INTEGER NOT NULL UNIQUE REFERENCES notifications(id),
    template_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    result_note TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS permission_profiles (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    revision INTEGER NOT NULL DEFAULT 1,
    managed INTEGER NOT NULL DEFAULT 1,
    grants_json TEXT NOT NULL,
    updated_by INTEGER NOT NULL REFERENCES members(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS permission_audits (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    operator_id INTEGER NOT NULL REFERENCES members(id),
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    reason TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS inventory_disposal_requests (
    id INTEGER PRIMARY KEY,
    resource_id INTEGER NOT NULL REFERENCES inventory(id),
    member_id INTEGER NOT NULL REFERENCES members(id),
    department_id INTEGER REFERENCES departments(id),
    quantity INTEGER NOT NULL CHECK(quantity>0),
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    reviewed_by INTEGER REFERENCES members(id),
    review_note TEXT NOT NULL DEFAULT '',
    disposal_id INTEGER REFERENCES inventory_disposals(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS activity_deletions (
    id INTEGER PRIMARY KEY,
    activity_id INTEGER NOT NULL UNIQUE REFERENCES activities(id),
    operator_id INTEGER NOT NULL REFERENCES members(id),
    reason TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS map_settings (
    id INTEGER PRIMARY KEY CHECK(id=1),
    web_key TEXT NOT NULL,
    service_key TEXT NOT NULL,
    security_code TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS resume_review_sessions (
    summary TEXT NOT NULL DEFAULT '',
    summary_through_id INTEGER NOT NULL DEFAULT 0,
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES members(id),
    application_ids_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS resume_review_messages (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES resume_review_sessions(id),
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    content TEXT NOT NULL,
    model_name TEXT NOT NULL DEFAULT '',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS assistant_conversations (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL REFERENCES members(id),
    title TEXT NOT NULL DEFAULT '新对话',
    revision INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL DEFAULT '',
    scope_key TEXT NOT NULL DEFAULT '',
    deleted_at TEXT,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS assistant_messages (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES assistant_conversations(id),
    role TEXT NOT NULL CHECK(role IN ('user','assistant')),
    content TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    result_json TEXT NOT NULL DEFAULT '{}',
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS assistant_preferences (
    id INTEGER PRIMARY KEY REFERENCES members(id),
    detail TEXT NOT NULL DEFAULT 'concise' CHECK(detail IN ('concise','detailed')),
    format TEXT NOT NULL DEFAULT 'auto' CHECK(format IN ('auto','steps','table')),
    remember INTEGER NOT NULL DEFAULT 1,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS permission_defaults (
    id INTEGER PRIMARY KEY,
    department_id INTEGER UNIQUE REFERENCES departments(id),
    enabled INTEGER NOT NULL DEFAULT 1,
    revision INTEGER NOT NULL DEFAULT 1,
    grants_json TEXT NOT NULL,
    updated_by INTEGER NOT NULL REFERENCES members(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS permission_defaults_global_idx ON permission_defaults((1)) WHERE department_id IS NULL;
CREATE TABLE IF NOT EXISTS permission_default_audits (
    id INTEGER PRIMARY KEY,
    department_id INTEGER REFERENCES departments(id),
    operator_id INTEGER NOT NULL REFERENCES members(id),
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    reason TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS account_reset_tokens (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    issued_by INTEGER NOT NULL REFERENCES members(id),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    reason TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS account_security_attempts (
    id INTEGER PRIMARY KEY,
    subject_hash TEXT NOT NULL,
    action TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS account_security_audits (
    id INTEGER PRIMARY KEY,
    member_id INTEGER NOT NULL REFERENCES members(id),
    operator_id INTEGER REFERENCES members(id),
    action TEXT NOT NULL,
    request_hash TEXT UNIQUE,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS application_profiles (
    id INTEGER PRIMARY KEY REFERENCES applications(id),
    college TEXT NOT NULL,
    major TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS application_departments (
    id INTEGER PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id),
    department_id INTEGER NOT NULL REFERENCES departments(id),
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(application_id,department_id)
);

CREATE TABLE IF NOT EXISTS resume_screenings (
    id INTEGER PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id),
    department_id INTEGER NOT NULL REFERENCES departments(id),
    material_hash TEXT NOT NULL,
    ai_status TEXT CHECK(ai_status IN ('qualified','pending','unqualified')),
    evidence_json TEXT NOT NULL DEFAULT '[]',
    ai_note TEXT NOT NULL DEFAULT '',
    human_status TEXT CHECK(human_status IN ('qualified','pending','unqualified')),
    human_note TEXT NOT NULL DEFAULT '',
    review_reason TEXT NOT NULL DEFAULT '',
    reviewed_by INTEGER REFERENCES members(id),
    reviewed_at TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(application_id,department_id)
);

CREATE TABLE IF NOT EXISTS resume_screening_history (
    id INTEGER PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id),
    department_id INTEGER NOT NULL REFERENCES departments(id),
    revision INTEGER NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('ai','human','legacy')),
    actor_id INTEGER REFERENCES members(id),
    snapshot_json TEXT NOT NULL,
    create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(application_id,department_id,revision)
);
