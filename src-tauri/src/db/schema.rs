use serde::{Deserialize, Serialize};

pub const CREATE_MIGRATIONS_TABLE: &str = r#"
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    checksum TEXT NOT NULL
);
"#;

pub const MIGRATION_V1_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_patients (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    patient_code TEXT NOT NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    gender TEXT NOT NULL,
    date_of_birth TEXT NULL,
    age INTEGER NOT NULL,
    allergies_json TEXT NOT NULL DEFAULT '[]',
    conditions_json TEXT NOT NULL DEFAULT '[]',
    encrypted_pii_payload BLOB NULL,
    nonce BLOB NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 1,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_patients_clinic ON local_patients(clinic_id);
CREATE INDEX IF NOT EXISTS idx_patients_sync_status ON local_patients(sync_status);

CREATE TABLE IF NOT EXISTS local_consultations (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    doctor_id TEXT NOT NULL,
    consultation_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DRAFT',
    chief_complaint TEXT NOT NULL,
    diagnosis TEXT NOT NULL,
    encrypted_clinical_snapshot BLOB NULL,
    nonce BLOB NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 1,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_consultations_clinic ON local_consultations(clinic_id);
CREATE INDEX IF NOT EXISTS idx_consultations_patient ON local_consultations(patient_id);
CREATE INDEX IF NOT EXISTS idx_consultations_sync_status ON local_consultations(sync_status);

CREATE TABLE IF NOT EXISTS local_prescriptions (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    consultation_id TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    doctor_id TEXT NOT NULL,
    prescription_number TEXT NOT NULL,
    revision_number INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    encrypted_items BLOB NULL,
    nonce BLOB NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 1,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_clinic ON local_prescriptions(clinic_id);
CREATE INDEX IF NOT EXISTS idx_prescriptions_consultation ON local_prescriptions(consultation_id);
CREATE INDEX IF NOT EXISTS idx_prescriptions_sync_status ON local_prescriptions(sync_status);

CREATE TABLE IF NOT EXISTS local_sync_outbox (
    id TEXT PRIMARY KEY,
    clinic_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    payload_json TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    synced_at TIMESTAMP NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_sync_status ON local_sync_outbox(sync_status, created_at);

CREATE TABLE IF NOT EXISTS local_sync_conflicts (
    id TEXT PRIMARY KEY,
    outbox_id TEXT NOT NULL REFERENCES local_sync_outbox(id),
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    server_version INTEGER NOT NULL,
    client_version INTEGER NOT NULL,
    server_payload TEXT NOT NULL,
    client_payload TEXT NOT NULL,
    conflict_reason TEXT NOT NULL,
    resolved_at TIMESTAMP NULL,
    resolution_strategy TEXT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"#;

/// Migration V2: Eliminates all plaintext patient demographics, consultation clinical details,
/// and outbox mutation payloads. Everything is stored as AES-256-GCM encrypted BLOBs with 96-bit nonces.
pub const MIGRATION_V2_SQL: &str = r#"
-- 1. Encrypted Patients Table (Zero Plaintext Demographics)
CREATE TABLE IF NOT EXISTS local_patients_v2 (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    patient_code TEXT NOT NULL,
    encrypted_demographics BLOB NOT NULL,
    nonce BLOB NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 1,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_patients_v2_clinic ON local_patients_v2(clinic_id);
CREATE INDEX IF NOT EXISTS idx_patients_v2_code ON local_patients_v2(clinic_id, patient_code);
CREATE INDEX IF NOT EXISTS idx_patients_v2_sync ON local_patients_v2(sync_status);

-- 2. Encrypted Consultations Table (Zero Plaintext Diagnosis/Complaints)
CREATE TABLE IF NOT EXISTS local_consultations_v2 (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    doctor_id TEXT NOT NULL,
    consultation_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DRAFT',
    encrypted_clinical_data BLOB NOT NULL,
    nonce BLOB NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 1,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_consultations_v2_clinic ON local_consultations_v2(clinic_id);
CREATE INDEX IF NOT EXISTS idx_consultations_v2_patient ON local_consultations_v2(patient_id);
CREATE INDEX IF NOT EXISTS idx_consultations_v2_sync ON local_consultations_v2(sync_status);

-- 3. Encrypted Prescriptions Table
CREATE TABLE IF NOT EXISTS local_prescriptions_v2 (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    consultation_id TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    doctor_id TEXT NOT NULL,
    prescription_number TEXT NOT NULL,
    revision_number INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    encrypted_items BLOB NOT NULL,
    nonce BLOB NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 1,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_v2_clinic ON local_prescriptions_v2(clinic_id);
CREATE INDEX IF NOT EXISTS idx_prescriptions_v2_consultation ON local_prescriptions_v2(consultation_id);
CREATE INDEX IF NOT EXISTS idx_prescriptions_v2_sync ON local_prescriptions_v2(sync_status);

-- 4. Encrypted Outbox Table (Zero Plaintext Mutation Payloads)
CREATE TABLE IF NOT EXISTS local_sync_outbox_v2 (
    id TEXT PRIMARY KEY,
    clinic_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    encrypted_payload BLOB NOT NULL,
    nonce BLOB NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    synced_at TIMESTAMP NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_v2_sync ON local_sync_outbox_v2(sync_status, created_at);
"#;

/// Migration V3: Introduces local synchronization state tracking (sequence, push/pull timestamps)
/// and extends local sync conflicts with explicit status and resolution payload.
pub const MIGRATION_V3_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_sync_state (
    clinic_id TEXT PRIMARY KEY,
    last_pulled_seq INTEGER NOT NULL DEFAULT 0,
    last_pulled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_pushed_at TIMESTAMP NULL,
    in_sync BOOLEAN NOT NULL DEFAULT 1
);
"#;

/// Migration V4: Introduces encrypted local invoices and clinical medicine formulary catalogue.
pub const MIGRATION_V4_SQL: &str = r#"
-- 1. Encrypted Local Invoices Table
CREATE TABLE IF NOT EXISTS local_invoices_v2 (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    consultation_id TEXT NULL,
    invoice_number TEXT NOT NULL,
    invoice_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DRAFT',
    payment_status TEXT NOT NULL DEFAULT 'UNPAID',
    subtotal_paise INTEGER NOT NULL,
    discount_paise INTEGER NOT NULL DEFAULT 0,
    tax_rate_percent REAL NOT NULL DEFAULT 0.0,
    tax_paise INTEGER NOT NULL DEFAULT 0,
    total_paise INTEGER NOT NULL,
    encrypted_billing_data BLOB NOT NULL,
    nonce BLOB NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 1,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_invoices_v2_clinic ON local_invoices_v2(clinic_id);
CREATE INDEX IF NOT EXISTS idx_invoices_v2_patient ON local_invoices_v2(clinic_id, patient_id);
CREATE INDEX IF NOT EXISTS idx_invoices_v2_consultation ON local_invoices_v2(clinic_id, consultation_id);
CREATE INDEX IF NOT EXISTS idx_invoices_v2_number ON local_invoices_v2(clinic_id, invoice_number);
CREATE INDEX IF NOT EXISTS idx_invoices_v2_sync ON local_invoices_v2(sync_status);

-- 2. Local Clinical Formulary Table
CREATE TABLE IF NOT EXISTS local_formulary_v2 (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    name TEXT NOT NULL,
    active_ingredient TEXT NULL,
    formulation TEXT NOT NULL,
    strength TEXT NOT NULL,
    default_dose TEXT NULL,
    default_route TEXT NULL,
    default_frequency TEXT NULL,
    default_duration TEXT NULL,
    default_instructions TEXT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_formulary_v2_clinic ON local_formulary_v2(clinic_id);
CREATE INDEX IF NOT EXISTS idx_formulary_v2_name ON local_formulary_v2(clinic_id, name);
CREATE INDEX IF NOT EXISTS idx_formulary_v2_formulation ON local_formulary_v2(clinic_id, formulation);
"#;

/// Migration V5: Introduces offline reference catalogue cache for CDCI medicines and search acceleration.
pub const MIGRATION_V5_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_catalogue_cache_v1 (
    id TEXT PRIMARY KEY,
    item_type TEXT NOT NULL,
    name TEXT NOT NULL,
    brand_name TEXT NULL,
    generic_name TEXT NULL,
    product_name TEXT NULL,
    dosage_form TEXT NULL,
    route TEXT NULL,
    active_ingredients_json TEXT NULL,
    strengths_json TEXT NOT NULL,
    raw_strength_summary TEXT NOT NULL DEFAULT '',
    is_combination INTEGER NOT NULL DEFAULT 0,
    is_verified INTEGER NOT NULL DEFAULT 1,
    source_provenance TEXT NOT NULL DEFAULT 'CDCI_NRCES_INDIA',
    cached_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_cat_cache_name ON local_catalogue_cache_v1(name);
CREATE INDEX IF NOT EXISTS idx_cat_cache_brand ON local_catalogue_cache_v1(brand_name);
CREATE INDEX IF NOT EXISTS idx_cat_cache_generic ON local_catalogue_cache_v1(generic_name);
CREATE INDEX IF NOT EXISTS idx_cat_cache_product ON local_catalogue_cache_v1(product_name);
CREATE INDEX IF NOT EXISTS idx_cat_cache_form ON local_catalogue_cache_v1(dosage_form);

CREATE TABLE IF NOT EXISTS catalogue_sync_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"#;

/// Migration V6: Introduces local clinic profile persistence for durable offline profile settings and tenancy details.
pub const MIGRATION_V6_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_clinic_profile (
    clinic_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    street TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    postal_code TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT 'India',
    location_link TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"#;

/// Migration V7: CDCI catalogue ProductMaster standalone backfill & reconciliation (104,367 records).
pub const MIGRATION_V7_SQL: &str = r#"
CREATE INDEX IF NOT EXISTS idx_cat_cache_product ON local_catalogue_cache_v1(product_name);
"#;

/// Migration V8: Introduces local doctor profile persistence for durable credentials (qualification, registration_number, mobile, gender).
pub const MIGRATION_V8_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_doctor_profile (
    doctor_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    qualification TEXT NOT NULL DEFAULT '',
    registration_number TEXT NOT NULL DEFAULT '',
    gender TEXT NOT NULL DEFAULT 'Male',
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
"#;

/// Migration V9: Introduces local inventory stock tracking for physical clinic supplies & pharmacy stock.
pub const MIGRATION_V9_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_inventory_stock_v1 (
    id TEXT PRIMARY KEY,
    clinic_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '',
    company TEXT NOT NULL DEFAULT '',
    quantity REAL NOT NULL DEFAULT 0,
    value REAL NULL,
    batch_number TEXT NULL,
    source_report TEXT NOT NULL DEFAULT 'STOCK REPORT (18-10-26)',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_inventory_stock_clinic ON local_inventory_stock_v1(clinic_id);
CREATE INDEX IF NOT EXISTS idx_inventory_stock_product ON local_inventory_stock_v1(clinic_id, product_name);
"#;

/// Migration V10: Introduces local clinical library and import batch tracking for doctor/clinic-imported medicine records.
pub const MIGRATION_V10_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_import_batches_v1 (
    id TEXT PRIMARY KEY,
    clinic_id TEXT NOT NULL,
    doctor_id TEXT NULL,
    file_name TEXT NOT NULL,
    total_rows INTEGER NOT NULL DEFAULT 0,
    valid_rows INTEGER NOT NULL DEFAULT 0,
    invalid_rows INTEGER NOT NULL DEFAULT 0,
    imported_rows INTEGER NOT NULL DEFAULT 0,
    skipped_rows INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'COMPLETED',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    rolled_back_at TIMESTAMP NULL
);

CREATE INDEX IF NOT EXISTS idx_import_batches_clinic ON local_import_batches_v1(clinic_id, created_at);

CREATE TABLE IF NOT EXISTS local_clinical_library_v1 (
    id TEXT PRIMARY KEY,
    server_id TEXT NULL,
    clinic_id TEXT NOT NULL,
    batch_id TEXT NULL REFERENCES local_import_batches_v1(id),
    name TEXT NOT NULL,
    generic_name TEXT NULL,
    brand_name TEXT NULL,
    composition TEXT NULL,
    strength TEXT NOT NULL DEFAULT '',
    formulation TEXT NOT NULL DEFAULT 'Tablet',
    dosage_form TEXT NULL,
    route TEXT NULL,
    manufacturer TEXT NULL,
    category TEXT NULL,
    pack_size TEXT NULL,
    mrp REAL NULL,
    storage_instructions TEXT NULL,
    default_dosage TEXT NULL,
    default_frequency TEXT NULL,
    default_duration TEXT NULL,
    default_instructions TEXT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_clinical_lib_clinic ON local_clinical_library_v1(clinic_id);
CREATE INDEX IF NOT EXISTS idx_clinical_lib_name ON local_clinical_library_v1(clinic_id, name);
CREATE INDEX IF NOT EXISTS idx_clinical_lib_generic ON local_clinical_library_v1(clinic_id, generic_name);
CREATE INDEX IF NOT EXISTS idx_clinical_lib_batch ON local_clinical_library_v1(batch_id);
"#;

/// Migration V11: Purges legacy CDCI reference tables and sync metadata following complete CDCI dataset removal.
pub const MIGRATION_V11_SQL: &str = r#"
DROP TABLE IF EXISTS local_catalogue_cache_v1;
DROP TABLE IF EXISTS local_catalogue_sync_state_v1;
"#;

/// Migration V12: Sequential patient ID counters per clinic (format AAA-0001 ... ZZZ-9999).
pub const MIGRATION_V12_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_seq_counters (
    clinic_id TEXT NOT NULL,
    sequence_name TEXT NOT NULL,
    last_seq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (clinic_id, sequence_name)
);

CREATE TABLE IF NOT EXISTS local_mutation_idempotency (
    clinic_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    patient_code TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (clinic_id, idempotency_key)
);
"#;

/// Migration V13: Patient mutation idempotency table for deduplicating offline mutation retries.
pub const MIGRATION_V13_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_mutation_idempotency (
    clinic_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    patient_code TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (clinic_id, idempotency_key)
);
"#;

/// Migration V14: Composite performance indexes, phone_hmac blind-index, last_visit_at metadata
/// triggers, and clinic-isolated FTS5 search indexes for local clinical library & stock.
pub const MIGRATION_V14_SQL: &str = r#"
-- 1. Patient query & blind-index indexes
CREATE INDEX IF NOT EXISTS idx_patients_v14_created ON local_patients(clinic_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_patients_v14_last_visit ON local_patients(clinic_id, last_visit_at DESC, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_patients_v14_phone_hmac ON local_patients(clinic_id, phone_hmac);
CREATE INDEX IF NOT EXISTS idx_patients_v14_server_id ON local_patients(clinic_id, server_id);

-- 2. Consultation composite indexes
CREATE INDEX IF NOT EXISTS idx_consultations_v14_patient_updated ON local_consultations(clinic_id, patient_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_consultations_v14_date ON local_consultations(clinic_id, consultation_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_consultations_v14_server_id ON local_consultations(clinic_id, server_id);

-- 3. Prescription composite indexes
CREATE INDEX IF NOT EXISTS idx_prescriptions_v14_patient_created ON local_prescriptions(clinic_id, patient_id, created_at DESC, revision_number DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_v14_consult_status ON local_prescriptions(clinic_id, consultation_id, status);
CREATE INDEX IF NOT EXISTS idx_prescriptions_v14_number ON local_prescriptions(clinic_id, prescription_number);

-- 4. Invoice composite index (replaces prefix-redundant idx_invoices_v2_patient)
DROP INDEX IF EXISTS idx_invoices_v2_patient;
CREATE INDEX IF NOT EXISTS idx_invoices_v14_patient_created ON local_invoices_v2(clinic_id, patient_id, created_at DESC);

-- 5. Triggers maintaining local_patients.last_visit_at incrementally on write
CREATE TRIGGER IF NOT EXISTS trg_consultations_last_visit_ai
AFTER INSERT ON local_consultations
WHEN NEW.status IN ('FINALIZED', 'COMPLETED')
BEGIN
    UPDATE local_patients
    SET last_visit_at = (
        SELECT COALESCE(c.consultation_date, c.created_at)
        FROM local_consultations c
        LEFT JOIN local_prescriptions rx
          ON (rx.consultation_id = c.id OR (c.server_id IS NOT NULL AND rx.consultation_id = c.server_id))
         AND rx.clinic_id = c.clinic_id
        WHERE c.clinic_id = local_patients.clinic_id
          AND (
              c.patient_id = local_patients.id
              OR c.patient_id = local_patients.patient_code
              OR (local_patients.server_id IS NOT NULL AND c.patient_id = local_patients.server_id)
          )
          AND (
              rx.status = 'ACTIVE'
              OR (c.status IN ('FINALIZED', 'COMPLETED') AND (rx.status IS NULL OR rx.status = 'ACTIVE'))
              OR c.status = 'FINALIZED'
          )
        ORDER BY c.consultation_date DESC, c.created_at DESC
        LIMIT 1
    )
    WHERE clinic_id = NEW.clinic_id
      AND (id = NEW.patient_id OR patient_code = NEW.patient_id OR (server_id IS NOT NULL AND server_id = NEW.patient_id));
END;

CREATE TRIGGER IF NOT EXISTS trg_consultations_last_visit_au
AFTER UPDATE OF status, consultation_date ON local_consultations
WHEN NEW.status IN ('FINALIZED', 'COMPLETED') OR OLD.status IN ('FINALIZED', 'COMPLETED')
BEGIN
    UPDATE local_patients
    SET last_visit_at = (
        SELECT COALESCE(c.consultation_date, c.created_at)
        FROM local_consultations c
        LEFT JOIN local_prescriptions rx
          ON (rx.consultation_id = c.id OR (c.server_id IS NOT NULL AND rx.consultation_id = c.server_id))
         AND rx.clinic_id = c.clinic_id
        WHERE c.clinic_id = local_patients.clinic_id
          AND (
              c.patient_id = local_patients.id
              OR c.patient_id = local_patients.patient_code
              OR (local_patients.server_id IS NOT NULL AND c.patient_id = local_patients.server_id)
          )
          AND (
              rx.status = 'ACTIVE'
              OR (c.status IN ('FINALIZED', 'COMPLETED') AND (rx.status IS NULL OR rx.status = 'ACTIVE'))
              OR c.status = 'FINALIZED'
          )
        ORDER BY c.consultation_date DESC, c.created_at DESC
        LIMIT 1
    )
    WHERE clinic_id = NEW.clinic_id
      AND (id = NEW.patient_id OR patient_code = NEW.patient_id OR (server_id IS NOT NULL AND server_id = NEW.patient_id));
END;

CREATE TRIGGER IF NOT EXISTS trg_prescriptions_last_visit_ai
AFTER INSERT ON local_prescriptions
WHEN NEW.status = 'ACTIVE'
BEGIN
    UPDATE local_patients
    SET last_visit_at = (
        SELECT COALESCE(c.consultation_date, c.created_at)
        FROM local_consultations c
        LEFT JOIN local_prescriptions rx
          ON (rx.consultation_id = c.id OR (c.server_id IS NOT NULL AND rx.consultation_id = c.server_id))
         AND rx.clinic_id = c.clinic_id
        WHERE c.clinic_id = local_patients.clinic_id
          AND (
              c.patient_id = local_patients.id
              OR c.patient_id = local_patients.patient_code
              OR (local_patients.server_id IS NOT NULL AND c.patient_id = local_patients.server_id)
          )
          AND (
              rx.status = 'ACTIVE'
              OR (c.status IN ('FINALIZED', 'COMPLETED') AND (rx.status IS NULL OR rx.status = 'ACTIVE'))
              OR c.status = 'FINALIZED'
          )
        ORDER BY c.consultation_date DESC, c.created_at DESC
        LIMIT 1
    )
    WHERE clinic_id = NEW.clinic_id
      AND (id = NEW.patient_id OR patient_code = NEW.patient_id OR (server_id IS NOT NULL AND server_id = NEW.patient_id));
END;

CREATE TRIGGER IF NOT EXISTS trg_prescriptions_last_visit_au
AFTER UPDATE OF status ON local_prescriptions
WHEN NEW.status = 'ACTIVE' OR OLD.status = 'ACTIVE'
BEGIN
    UPDATE local_patients
    SET last_visit_at = (
        SELECT COALESCE(c.consultation_date, c.created_at)
        FROM local_consultations c
        LEFT JOIN local_prescriptions rx
          ON (rx.consultation_id = c.id OR (c.server_id IS NOT NULL AND rx.consultation_id = c.server_id))
         AND rx.clinic_id = c.clinic_id
        WHERE c.clinic_id = local_patients.clinic_id
          AND (
              c.patient_id = local_patients.id
              OR c.patient_id = local_patients.patient_code
              OR (local_patients.server_id IS NOT NULL AND c.patient_id = local_patients.server_id)
          )
          AND (
              rx.status = 'ACTIVE'
              OR (c.status IN ('FINALIZED', 'COMPLETED') AND (rx.status IS NULL OR rx.status = 'ACTIVE'))
              OR c.status = 'FINALIZED'
          )
        ORDER BY c.consultation_date DESC, c.created_at DESC
        LIMIT 1
    )
    WHERE clinic_id = NEW.clinic_id
      AND (id = NEW.patient_id OR patient_code = NEW.patient_id OR (server_id IS NOT NULL AND server_id = NEW.patient_id));
END;

-- 6. Clinic-scoped FTS5 search indexes for local clinical library and inventory stock
CREATE VIRTUAL TABLE IF NOT EXISTS local_clinical_library_fts USING fts5(
    item_id UNINDEXED,
    clinic_id UNINDEXED,
    name,
    generic_name,
    brand_name,
    composition,
    tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS trg_clinical_lib_fts_ai
AFTER INSERT ON local_clinical_library_v1
WHEN NEW.is_active = 1
BEGIN
    INSERT INTO local_clinical_library_fts (item_id, clinic_id, name, generic_name, brand_name, composition)
    VALUES (NEW.id, NEW.clinic_id, NEW.name, COALESCE(NEW.generic_name, ''), COALESCE(NEW.brand_name, ''), COALESCE(NEW.composition, ''));
END;

CREATE TRIGGER IF NOT EXISTS trg_clinical_lib_fts_au
AFTER UPDATE ON local_clinical_library_v1
BEGIN
    DELETE FROM local_clinical_library_fts WHERE item_id = OLD.id;
    INSERT INTO local_clinical_library_fts (item_id, clinic_id, name, generic_name, brand_name, composition)
    SELECT NEW.id, NEW.clinic_id, NEW.name, COALESCE(NEW.generic_name, ''), COALESCE(NEW.brand_name, ''), COALESCE(NEW.composition, '')
    WHERE NEW.is_active = 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_clinical_lib_fts_ad
AFTER DELETE ON local_clinical_library_v1
BEGIN
    DELETE FROM local_clinical_library_fts WHERE item_id = OLD.id;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS local_inventory_stock_fts USING fts5(
    item_id UNINDEXED,
    clinic_id UNINDEXED,
    product_name,
    company,
    tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS trg_inventory_stock_fts_ai
AFTER INSERT ON local_inventory_stock_v1
BEGIN
    INSERT INTO local_inventory_stock_fts (item_id, clinic_id, product_name, company)
    VALUES (NEW.id, NEW.clinic_id, NEW.product_name, COALESCE(NEW.company, ''));
END;

CREATE TRIGGER IF NOT EXISTS trg_inventory_stock_fts_au
AFTER UPDATE ON local_inventory_stock_v1
BEGIN
    DELETE FROM local_inventory_stock_fts WHERE item_id = OLD.id;
    INSERT INTO local_inventory_stock_fts (item_id, clinic_id, product_name, company)
    VALUES (NEW.id, NEW.clinic_id, NEW.product_name, COALESCE(NEW.company, ''));
END;

CREATE TRIGGER IF NOT EXISTS trg_inventory_stock_fts_ad
AFTER DELETE ON local_inventory_stock_v1
BEGIN
    DELETE FROM local_inventory_stock_fts WHERE item_id = OLD.id;
END;
"#;

/// Migration V15 trigger: Enforce clinic-scoped `(clinic_id, prescription_number, revision_number)`
/// uniqueness on all future inserts while preserving any historical records unchanged.
pub const MIGRATION_V15_TRIGGERS_SQL: &str = r#"
CREATE TRIGGER IF NOT EXISTS trg_prescriptions_v15_prevent_duplicate_number
BEFORE INSERT ON local_prescriptions
WHEN EXISTS(
    SELECT 1 FROM local_prescriptions
    WHERE clinic_id = NEW.clinic_id
      AND prescription_number = NEW.prescription_number
      AND revision_number = NEW.revision_number
)
BEGIN
    SELECT RAISE(ABORT, 'DUPLICATE_PRESCRIPTION_NUMBER_REVISION');
END;
"#;

/// Migration V16: OPD + IPD Inpatient Admission & Discharge Card Architecture (AES-256-GCM encrypted, local-only).
pub const MIGRATION_V16_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_ipd_admissions (
    id TEXT PRIMARY KEY,
    clinic_id TEXT NOT NULL,
    patient_id TEXT NOT NULL REFERENCES local_patients(id) ON DELETE CASCADE,
    udi_id TEXT NOT NULL,
    admission_number TEXT NOT NULL,
    admission_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ADMITTED' CHECK(status IN ('ADMITTED', 'UNDER_TREATMENT', 'DISCHARGED')),
    discharged_at TEXT NULL,
    encrypted_clinical_data BLOB NOT NULL,
    nonce BLOB NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'LOCAL_ONLY',
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ipd_adm_v16_unique_num
    ON local_ipd_admissions(clinic_id, admission_number);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ipd_adm_v16_one_active_per_patient
    ON local_ipd_admissions(clinic_id, patient_id)
    WHERE status IN ('ADMITTED', 'UNDER_TREATMENT');

CREATE INDEX IF NOT EXISTS idx_ipd_adm_v16_patient
    ON local_ipd_admissions(clinic_id, patient_id, admission_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ipd_adm_v16_udi
    ON local_ipd_admissions(clinic_id, udi_id);

CREATE INDEX IF NOT EXISTS idx_ipd_adm_v16_status
    ON local_ipd_admissions(clinic_id, status);

CREATE TABLE IF NOT EXISTS local_ipd_discharges (
    id TEXT PRIMARY KEY,
    clinic_id TEXT NOT NULL,
    admission_id TEXT NOT NULL UNIQUE REFERENCES local_ipd_admissions(id) ON DELETE CASCADE,
    patient_id TEXT NOT NULL REFERENCES local_patients(id) ON DELETE CASCADE,
    udi_id TEXT NOT NULL,
    admission_number TEXT NOT NULL,
    discharge_number TEXT NOT NULL,
    discharge_date TEXT NOT NULL,
    encrypted_discharge_data BLOB NOT NULL,
    nonce BLOB NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'LOCAL_ONLY',
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ipd_dis_v16_unique_num
    ON local_ipd_discharges(clinic_id, discharge_number);

CREATE INDEX IF NOT EXISTS idx_ipd_dis_v16_patient
    ON local_ipd_discharges(clinic_id, patient_id, discharge_date DESC);

CREATE TRIGGER IF NOT EXISTS trg_patients_v16_udi_immutable
BEFORE UPDATE ON local_patients
WHEN OLD.udi_id IS NOT NULL AND (NEW.udi_id IS NULL OR NEW.udi_id != OLD.udi_id)
BEGIN
    SELECT RAISE(ABORT, 'UDI_ID_IMMUTABLE');
END;
"#;

/// Migration V17: Canonical UHID (`HMS-MUM-YYYY-NNNNNN`) column naming, immutable UHID guard,
/// and strict Under Treatment / Discharged admission invariants preserving all V15/V16 records.
pub const MIGRATION_V17_INDEXES_AND_TRIGGERS_SQL: &str = r#"
DROP TRIGGER IF EXISTS trg_patients_v16_udi_immutable;
DROP INDEX IF EXISTS idx_patients_v16_udi;
DROP INDEX IF EXISTS idx_ipd_adm_v16_udi;
DROP INDEX IF EXISTS idx_ipd_adm_v16_one_active_per_patient;

UPDATE local_ipd_admissions
SET status = 'UNDER_TREATMENT'
WHERE status = 'ADMITTED';

CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_v17_uhid
    ON local_patients(clinic_id, uhid)
    WHERE uhid IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ipd_adm_v17_uhid
    ON local_ipd_admissions(clinic_id, uhid);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ipd_adm_v17_one_active_per_patient
    ON local_ipd_admissions(clinic_id, patient_id)
    WHERE status IN ('ADMITTED', 'UNDER_TREATMENT');

CREATE TRIGGER IF NOT EXISTS trg_patients_v17_uhid_immutable
BEFORE UPDATE ON local_patients
WHEN OLD.uhid IS NOT NULL AND (NEW.uhid IS NULL OR NEW.uhid != OLD.uhid)
BEGIN
    SELECT RAISE(ABORT, 'UHID_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS trg_ipd_adm_v17_prevent_reopen
BEFORE UPDATE ON local_ipd_admissions
WHEN OLD.status = 'DISCHARGED'
BEGIN
    SELECT RAISE(ABORT, 'DISCHARGED_ADMISSION_IMMUTABLE');
END;
"#;

/// Migration V18: Prescription patient-isolation audit table & strict ownership triggers.
pub const MIGRATION_V18_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_data_integrity_audit (
    id TEXT PRIMARY KEY NOT NULL,
    clinic_id TEXT NOT NULL,
    prescription_id TEXT NOT NULL,
    consultation_id TEXT NULL,
    prescription_patient_id TEXT NULL,
    consultation_patient_id TEXT NULL,
    issue_type TEXT NOT NULL,
    details TEXT NOT NULL,
    detected_at TEXT NOT NULL DEFAULT (datetime('now')),
    resolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_data_integrity_audit_clinic
    ON local_data_integrity_audit(clinic_id, resolved);
CREATE UNIQUE INDEX IF NOT EXISTS idx_data_integrity_audit_unique_issue
    ON local_data_integrity_audit(clinic_id, prescription_id, issue_type);
"#;

pub const MIGRATION_V18_TRIGGERS_SQL: &str = r#"
CREATE TRIGGER IF NOT EXISTS trg_prescriptions_v18_ownership_immutable
BEFORE UPDATE ON local_prescriptions
WHEN NEW.clinic_id != OLD.clinic_id
  OR NEW.patient_id != OLD.patient_id
  OR NEW.consultation_id != OLD.consultation_id
BEGIN
    SELECT RAISE(ABORT, 'PRESCRIPTION_OWNERSHIP_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS trg_consultations_v18_ownership_immutable
BEFORE UPDATE ON local_consultations
WHEN NEW.clinic_id != OLD.clinic_id
  OR NEW.patient_id != OLD.patient_id
BEGIN
    SELECT RAISE(ABORT, 'CONSULTATION_OWNERSHIP_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS trg_prescriptions_v18_match_consultation_owner
BEFORE INSERT ON local_prescriptions
WHEN EXISTS (
    SELECT 1 FROM local_consultations c
    WHERE c.id = NEW.consultation_id OR c.server_id = NEW.consultation_id
)
AND NOT EXISTS (
    SELECT 1 FROM local_consultations c
    WHERE (c.id = NEW.consultation_id OR c.server_id = NEW.consultation_id)
      AND c.clinic_id = NEW.clinic_id
      AND (
          c.patient_id = NEW.patient_id
          OR EXISTS (
              SELECT 1 FROM local_patients p
              WHERE p.clinic_id = NEW.clinic_id
                AND NEW.patient_id IN (p.id, COALESCE(p.patient_code, ''), COALESCE(p.server_id, ''))
                AND c.patient_id IN (p.id, COALESCE(p.patient_code, ''), COALESCE(p.server_id, ''))
          )
      )
)
BEGIN
    SELECT RAISE(ABORT, 'PRESCRIPTION_CONSULTATION_OWNER_MISMATCH');
END;
"#;

/// Migration V19: Adds optional co-doctor / consultant credentials to local doctor profile.
pub const MIGRATION_V19_SQL: &str = r#"
ALTER TABLE local_doctor_profile ADD COLUMN co_doctor_name TEXT NOT NULL DEFAULT '';
ALTER TABLE local_doctor_profile ADD COLUMN co_doctor_qualification TEXT NOT NULL DEFAULT '';
ALTER TABLE local_doctor_profile ADD COLUMN co_doctor_registration_number TEXT NOT NULL DEFAULT '';
"#;

/// Migration V20: Adds co_doctors_json to store multiple co-doctors / consultants.
pub const MIGRATION_V20_SQL: &str = r#"
ALTER TABLE local_doctor_profile ADD COLUMN co_doctors_json TEXT NOT NULL DEFAULT '';
"#;

/// Migration V21: clinic-scoped reusable advice text with encrypted content and sync metadata.
pub const MIGRATION_V21_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS local_advice_instructions (
    id TEXT PRIMARY KEY NOT NULL,
    clinic_id TEXT NOT NULL,
    server_id TEXT NULL,
    encrypted_text BLOB NOT NULL,
    nonce BLOB NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
    sync_status TEXT NOT NULL DEFAULT 'PENDING',
    server_version INTEGER NOT NULL DEFAULT 0,
    local_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_advice_instructions_clinic
    ON local_advice_instructions(clinic_id, is_deleted, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_advice_instructions_server_id
    ON local_advice_instructions(clinic_id, server_id);
"#;

/// Migration V22: prevent deleting a patient while dependent clinical history exists.
pub const MIGRATION_V22_SQL: &str = r#"
CREATE TRIGGER IF NOT EXISTS trg_ipd_admissions_v22_patient_clinic_insert
BEFORE INSERT ON local_ipd_admissions
WHEN NOT EXISTS (
    SELECT 1 FROM local_patients p
    WHERE p.id = NEW.patient_id AND p.clinic_id = NEW.clinic_id
)
BEGIN
    SELECT RAISE(ABORT, 'IPD_ADMISSION_PATIENT_CLINIC_MISMATCH');
END;

CREATE TRIGGER IF NOT EXISTS trg_ipd_admissions_v22_patient_clinic_update
BEFORE UPDATE ON local_ipd_admissions
WHEN NOT EXISTS (
    SELECT 1 FROM local_patients p
    WHERE p.id = NEW.patient_id AND p.clinic_id = NEW.clinic_id
)
BEGIN
    SELECT RAISE(ABORT, 'IPD_ADMISSION_PATIENT_CLINIC_MISMATCH');
END;

CREATE TRIGGER IF NOT EXISTS trg_ipd_admissions_v22_ownership_immutable
BEFORE UPDATE ON local_ipd_admissions
WHEN NEW.clinic_id != OLD.clinic_id
  OR NEW.patient_id != OLD.patient_id
  OR NEW.uhid != OLD.uhid
  OR NEW.admission_number != OLD.admission_number
BEGIN
    SELECT RAISE(ABORT, 'IPD_ADMISSION_OWNERSHIP_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS trg_ipd_discharges_v22_owner_insert
BEFORE INSERT ON local_ipd_discharges
WHEN NOT EXISTS (
    SELECT 1 FROM local_ipd_admissions a
    JOIN local_patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
    WHERE a.id = NEW.admission_id
      AND a.clinic_id = NEW.clinic_id
      AND a.patient_id = NEW.patient_id
      AND p.id = NEW.patient_id
)
BEGIN
    SELECT RAISE(ABORT, 'IPD_DISCHARGE_OWNER_MISMATCH');
END;

CREATE TRIGGER IF NOT EXISTS trg_ipd_discharges_v22_owner_update
BEFORE UPDATE ON local_ipd_discharges
WHEN NOT EXISTS (
    SELECT 1 FROM local_ipd_admissions a
    JOIN local_patients p ON p.id = a.patient_id AND p.clinic_id = a.clinic_id
    WHERE a.id = NEW.admission_id
      AND a.clinic_id = NEW.clinic_id
      AND a.patient_id = NEW.patient_id
      AND p.id = NEW.patient_id
)
BEGIN
    SELECT RAISE(ABORT, 'IPD_DISCHARGE_OWNER_MISMATCH');
END;

CREATE TRIGGER IF NOT EXISTS trg_patients_v22_restrict_delete_with_history
BEFORE DELETE ON local_patients
WHEN EXISTS (
    SELECT 1 FROM local_consultations
    WHERE clinic_id = OLD.clinic_id
      AND patient_id IN (OLD.id, OLD.patient_code, COALESCE(OLD.server_id, ''))
    UNION ALL
    SELECT 1 FROM local_prescriptions
    WHERE clinic_id = OLD.clinic_id
      AND patient_id IN (OLD.id, OLD.patient_code, COALESCE(OLD.server_id, ''))
    UNION ALL
    SELECT 1 FROM local_invoices_v2
    WHERE clinic_id = OLD.clinic_id
      AND patient_id IN (OLD.id, OLD.patient_code, COALESCE(OLD.server_id, ''))
    UNION ALL
    SELECT 1 FROM local_ipd_admissions
    WHERE clinic_id = OLD.clinic_id AND patient_id = OLD.id
    UNION ALL
    SELECT 1 FROM local_ipd_discharges
    WHERE clinic_id = OLD.clinic_id AND patient_id = OLD.id
)
BEGIN
    SELECT RAISE(ABORT, 'PATIENT_HAS_LINKED_HISTORY');
END;
"#;

/// Migration V23: soft-delete/archival tombstones on `local_patients` so deleted patients
/// disappear from all active lists/searches/counts and sync safely without orphaning history.
pub const MIGRATION_V23_SQL: &str = r#"
CREATE INDEX IF NOT EXISTS idx_patients_v23_clinic_active
    ON local_patients(clinic_id, is_deleted, created_at DESC, id DESC);
"#;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PrescriptionIntegrityAuditRecord {
    pub id: String,
    pub clinic_id: String,
    pub prescription_id: String,
    pub consultation_id: Option<String>,
    pub prescription_patient_id: Option<String>,
    pub consultation_patient_id: Option<String>,
    pub issue_type: String,
    pub details: String,
    pub detected_at: String,
    pub resolved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DoctorProfileRecord {
    pub doctor_id: String,
    pub full_name: String,
    pub email: String,
    pub phone: String,
    pub qualification: String,
    pub registration_number: String,
    pub gender: String,
    #[serde(default)]
    pub co_doctor_name: Option<String>,
    #[serde(default)]
    pub co_doctor_qualification: Option<String>,
    #[serde(default)]
    pub co_doctor_registration_number: Option<String>,
    #[serde(default)]
    pub co_doctors_json: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveDoctorProfileArgs {
    pub doctor_id: String,
    pub full_name: String,
    pub email: String,
    pub phone: Option<String>,
    pub qualification: Option<String>,
    pub registration_number: Option<String>,
    pub gender: Option<String>,
    #[serde(default)]
    pub co_doctor_name: Option<String>,
    #[serde(default)]
    pub co_doctor_qualification: Option<String>,
    #[serde(default)]
    pub co_doctor_registration_number: Option<String>,
    #[serde(default)]
    pub co_doctors_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ClinicProfileRecord {
    pub clinic_id: String,
    pub name: String,
    pub slug: String,
    pub phone: String,
    pub email: String,
    pub street: String,
    pub city: String,
    pub state: String,
    pub postal_code: String,
    pub country: String,
    pub location_link: String,
    pub updated_at: Option<String>,
}


#[derive(Debug, Serialize, Deserialize)]
pub struct PatientDemographics {
    pub name: String,
    pub phone: String,
    pub gender: String,
    pub date_of_birth: Option<String>,
    pub age: i32,
    pub allergies: Vec<String>,
    pub conditions: Vec<String>,
    pub sensitive_notes: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ClinicalData {
    pub chief_complaint: String,
    pub diagnosis: String,
    pub clinical_snapshot_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PatientRecord {
    pub id: String,
    pub server_id: Option<String>,
    pub clinic_id: String,
    pub patient_code: String,
    pub name: String,
    pub phone: String,
    pub gender: String,
    pub date_of_birth: Option<String>,
    pub age: i32,
    pub allergies: Vec<String>,
    pub conditions: Vec<String>,
    pub sensitive_notes: Option<String>,
    pub sync_status: String,
    pub server_version: i32,
    pub local_version: i32,
    pub updated_at: String,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub last_visit: Option<String>,
    #[serde(default)]
    pub uhid: Option<String>,
    #[serde(default)]
    pub ipd_status: Option<String>,
    #[serde(default)]
    pub active_admission_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IpdAssignedDoctor {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub qualification: Option<String>,
    #[serde(default)]
    pub registration: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IpdAdmissionClinicalData {
    pub admission_reason: String,
    pub diagnosis: String,
    #[serde(default)]
    pub attending_doctor_id: Option<String>,
    pub attending_doctor_name: String,
    #[serde(default)]
    pub attending_doctor_qualification: Option<String>,
    #[serde(default)]
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Vec<IpdAssignedDoctor>,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub ward: String,
    #[serde(default)]
    pub room: String,
    #[serde(default)]
    pub bed: String,
    #[serde(default)]
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub referral_type: Option<String>,
    #[serde(default)]
    pub referred_doctor_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpdAdmissionRecord {
    pub id: String,
    pub clinic_id: String,
    pub patient_id: String,
    pub uhid: String,
    pub admission_number: String,
    pub admission_date: String,
    pub status: String,
    pub discharged_at: Option<String>,
    pub admission_reason: String,
    pub diagnosis: String,
    pub attending_doctor_id: Option<String>,
    pub attending_doctor_name: String,
    pub attending_doctor_qualification: Option<String>,
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Vec<IpdAssignedDoctor>,
    pub department: String,
    pub ward: String,
    pub room: String,
    pub bed: String,
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub referral_type: String,
    #[serde(default)]
    pub referred_doctor_name: Option<String>,
    #[serde(default)]
    pub has_discharge_card: bool,
    #[serde(default)]
    pub discharge_card_id: Option<String>,
    pub sync_status: String,
    pub local_version: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IpdDischargeMedicine {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub formulation: String,
    #[serde(default)]
    pub strength: String,
    #[serde(default)]
    pub dose: String,
    #[serde(default)]
    pub frequency: String,
    #[serde(default)]
    pub duration: String,
    #[serde(default)]
    pub food: String,
    #[serde(default)]
    pub directions: String,
    #[serde(default)]
    pub route: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IpdInvestigationEntry {
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub findings: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IpdVitals {
    #[serde(default)]
    pub systolic: String,
    #[serde(default)]
    pub diastolic: String,
    #[serde(default)]
    pub heart_rate: String,
    #[serde(default)]
    pub spo2: String,
    #[serde(default)]
    pub bsl: String,
    #[serde(default)]
    pub temperature: String,
    #[serde(default)]
    pub height: String,
    #[serde(default)]
    pub weight: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct IpdDischargeData {
    pub admission_date: String,
    pub discharge_date: String,
    pub final_diagnosis: String,
    #[serde(default)]
    pub provisional_diagnosis: Option<String>,
    pub treatment_summary: String,
    #[serde(default)]
    pub procedures: Vec<String>,
    #[serde(default)]
    pub discharge_medicines: Vec<IpdDischargeMedicine>,
    #[serde(default)]
    pub discharge_medicines_text: Option<String>,
    #[serde(default)]
    pub discharge_instructions: String,
    #[serde(default)]
    pub follow_up_recommendations: String,
    pub attending_doctor_name: String,
    #[serde(default)]
    pub attending_doctor_qualification: Option<String>,
    #[serde(default)]
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Vec<IpdAssignedDoctor>,
    #[serde(default)]
    pub department: String,
    #[serde(default)]
    pub ward: String,
    #[serde(default)]
    pub room: String,
    #[serde(default)]
    pub bed: String,
    #[serde(default)]
    pub condition_at_discharge: Option<String>,
    #[serde(default)]
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub vitals: Option<IpdVitals>,
    #[serde(default)]
    pub systemic_examination: Option<String>,
    #[serde(default)]
    pub investigations: Option<String>,
    #[serde(default)]
    pub further_plan: Option<String>,
    #[serde(default)]
    pub rmo_name: Option<String>,
    #[serde(default)]
    pub rmo_qualification: Option<String>,
    #[serde(default)]
    pub consultant_name: Option<String>,
    #[serde(default)]
    pub consultant_qualification: Option<String>,
    #[serde(default)]
    pub consultant_registration: Option<String>,
    #[serde(default)]
    pub nature_of_discharge: Option<String>,
    #[serde(default)]
    pub secondary_diagnosis: Option<String>,
    #[serde(default)]
    pub associated_conditions: Option<String>,
    #[serde(default)]
    pub chief_complaints: Vec<String>,
    #[serde(default)]
    pub chief_complaints_text: Option<String>,
    #[serde(default)]
    pub general_examination_findings: Option<String>,
    #[serde(default)]
    pub systemic_cvs: Option<String>,
    #[serde(default)]
    pub systemic_cns: Option<String>,
    #[serde(default)]
    pub systemic_rs: Option<String>,
    #[serde(default)]
    pub systemic_pa: Option<String>,
    #[serde(default)]
    pub systemic_other: Option<String>,
    #[serde(default)]
    pub radiological_investigations: Vec<IpdInvestigationEntry>,
    #[serde(default)]
    pub pathological_investigations: Vec<IpdInvestigationEntry>,
    #[serde(default)]
    pub treatment_plan_medical: Option<String>,
    #[serde(default)]
    pub treatment_plan_surgical: Option<String>,
    #[serde(default)]
    pub treatment_plan_other: Option<String>,
    #[serde(default)]
    pub course_of_hospital: Option<String>,
    #[serde(default)]
    pub treatment_given_medicines: Vec<IpdDischargeMedicine>,
    #[serde(default)]
    pub diet_instructions: Option<String>,
    #[serde(default)]
    pub activity_restrictions: Option<String>,
    #[serde(default)]
    pub wound_care: Option<String>,
    #[serde(default)]
    pub follow_up_date: Option<String>,
    #[serde(default)]
    pub emergency_contact_number: Option<String>,
    #[serde(default)]
    pub emergency_warning_message: Option<String>,
    #[serde(default)]
    pub emergency_warning_signs: Vec<String>,
    #[serde(default)]
    pub referral_type: Option<String>,
    #[serde(default)]
    pub referred_doctor_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpdDischargeRecord {
    pub id: String,
    pub clinic_id: String,
    pub admission_id: String,
    pub patient_id: String,
    pub uhid: String,
    pub admission_number: String,
    pub discharge_number: String,
    pub admission_date: String,
    pub discharge_date: String,
    pub final_diagnosis: String,
    #[serde(default)]
    pub provisional_diagnosis: Option<String>,
    pub treatment_summary: String,
    pub procedures: Vec<String>,
    pub discharge_medicines: Vec<IpdDischargeMedicine>,
    #[serde(default)]
    pub discharge_medicines_text: Option<String>,
    pub discharge_instructions: String,
    pub follow_up_recommendations: String,
    pub attending_doctor_name: String,
    pub attending_doctor_qualification: Option<String>,
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Vec<IpdAssignedDoctor>,
    pub department: String,
    pub ward: String,
    pub room: String,
    pub bed: String,
    pub condition_at_discharge: Option<String>,
    #[serde(default)]
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub referral_type: Option<String>,
    #[serde(default)]
    pub referred_doctor_name: Option<String>,
    #[serde(default)]
    pub vitals: Option<IpdVitals>,
    #[serde(default)]
    pub systemic_examination: Option<String>,
    #[serde(default)]
    pub investigations: Option<String>,
    #[serde(default)]
    pub further_plan: Option<String>,
    #[serde(default)]
    pub rmo_name: Option<String>,
    #[serde(default)]
    pub rmo_qualification: Option<String>,
    #[serde(default)]
    pub consultant_name: Option<String>,
    #[serde(default)]
    pub consultant_qualification: Option<String>,
    #[serde(default)]
    pub consultant_registration: Option<String>,
    #[serde(default)]
    pub nature_of_discharge: Option<String>,
    #[serde(default)]
    pub secondary_diagnosis: Option<String>,
    #[serde(default)]
    pub associated_conditions: Option<String>,
    #[serde(default)]
    pub chief_complaints: Vec<String>,
    #[serde(default)]
    pub chief_complaints_text: Option<String>,
    #[serde(default)]
    pub general_examination_findings: Option<String>,
    #[serde(default)]
    pub systemic_cvs: Option<String>,
    #[serde(default)]
    pub systemic_cns: Option<String>,
    #[serde(default)]
    pub systemic_rs: Option<String>,
    #[serde(default)]
    pub systemic_pa: Option<String>,
    #[serde(default)]
    pub systemic_other: Option<String>,
    #[serde(default)]
    pub radiological_investigations: Vec<IpdInvestigationEntry>,
    #[serde(default)]
    pub pathological_investigations: Vec<IpdInvestigationEntry>,
    #[serde(default)]
    pub treatment_plan_medical: Option<String>,
    #[serde(default)]
    pub treatment_plan_surgical: Option<String>,
    #[serde(default)]
    pub treatment_plan_other: Option<String>,
    #[serde(default)]
    pub course_of_hospital: Option<String>,
    #[serde(default)]
    pub treatment_given_medicines: Vec<IpdDischargeMedicine>,
    #[serde(default)]
    pub diet_instructions: Option<String>,
    #[serde(default)]
    pub activity_restrictions: Option<String>,
    #[serde(default)]
    pub wound_care: Option<String>,
    #[serde(default)]
    pub follow_up_date: Option<String>,
    #[serde(default)]
    pub emergency_contact_number: Option<String>,
    #[serde(default)]
    pub emergency_warning_message: Option<String>,
    #[serde(default)]
    pub emergency_warning_signs: Vec<String>,
    pub sync_status: String,
    pub local_version: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisterIpdPatientArgs {
    pub clinic_id: String,
    pub patient_code: String,
    pub name: String,
    pub phone: String,
    pub gender: String,
    pub date_of_birth: Option<String>,
    pub age: i32,
    pub allergies: Vec<String>,
    pub conditions: Vec<String>,
    pub sensitive_notes: Option<String>,
    pub client_mutation_id: Option<String>,
    pub admission_date: String,
    pub admission_reason: String,
    pub diagnosis: String,
    pub attending_doctor_id: Option<String>,
    pub attending_doctor_name: String,
    pub attending_doctor_qualification: Option<String>,
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Vec<IpdAssignedDoctor>,
    pub department: String,
    pub ward: String,
    pub room: String,
    pub bed: String,
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub referral_type: Option<String>,
    #[serde(default)]
    pub referred_doctor_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegisterIpdPatientResult {
    pub patient: PatientRecord,
    pub admission: IpdAdmissionRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdmitPatientToIpdArgs {
    pub clinic_id: String,
    pub patient_id: String,
    pub admission_date: String,
    pub admission_reason: String,
    pub diagnosis: String,
    pub attending_doctor_id: Option<String>,
    pub attending_doctor_name: String,
    pub attending_doctor_qualification: Option<String>,
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Vec<IpdAssignedDoctor>,
    pub department: String,
    pub ward: String,
    pub room: String,
    pub bed: String,
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub referral_type: Option<String>,
    #[serde(default)]
    pub referred_doctor_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateIpdAdmissionArgs {
    pub clinic_id: String,
    pub admission_id: String,
    pub status: Option<String>,
    pub admission_reason: Option<String>,
    pub diagnosis: Option<String>,
    pub attending_doctor_id: Option<String>,
    pub attending_doctor_name: Option<String>,
    pub attending_doctor_qualification: Option<String>,
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Option<Vec<IpdAssignedDoctor>>,
    pub department: Option<String>,
    pub ward: Option<String>,
    pub room: Option<String>,
    pub bed: Option<String>,
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub referral_type: Option<String>,
    #[serde(default)]
    pub referred_doctor_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CreateIpdDischargeArgs {
    pub clinic_id: String,
    pub admission_id: String,
    pub discharge_date: String,
    pub final_diagnosis: String,
    #[serde(default)]
    pub provisional_diagnosis: Option<String>,
    pub treatment_summary: String,
    #[serde(default)]
    pub procedures: Vec<String>,
    #[serde(default)]
    pub discharge_medicines: Vec<IpdDischargeMedicine>,
    #[serde(default)]
    pub discharge_medicines_text: Option<String>,
    #[serde(default)]
    pub discharge_instructions: String,
    #[serde(default)]
    pub follow_up_recommendations: String,
    pub attending_doctor_name: Option<String>,
    pub attending_doctor_qualification: Option<String>,
    pub attending_doctor_registration: Option<String>,
    #[serde(default)]
    pub additional_doctors: Option<Vec<IpdAssignedDoctor>>,
    pub condition_at_discharge: Option<String>,
    #[serde(default)]
    pub clinical_notes: Option<String>,
    #[serde(default)]
    pub vitals: Option<IpdVitals>,
    #[serde(default)]
    pub systemic_examination: Option<String>,
    #[serde(default)]
    pub investigations: Option<String>,
    #[serde(default)]
    pub further_plan: Option<String>,
    #[serde(default)]
    pub rmo_name: Option<String>,
    #[serde(default)]
    pub rmo_qualification: Option<String>,
    #[serde(default)]
    pub consultant_name: Option<String>,
    #[serde(default)]
    pub consultant_qualification: Option<String>,
    #[serde(default)]
    pub consultant_registration: Option<String>,
    #[serde(default)]
    pub nature_of_discharge: Option<String>,
    #[serde(default)]
    pub secondary_diagnosis: Option<String>,
    #[serde(default)]
    pub associated_conditions: Option<String>,
    #[serde(default)]
    pub chief_complaints: Vec<String>,
    #[serde(default)]
    pub chief_complaints_text: Option<String>,
    #[serde(default)]
    pub general_examination_findings: Option<String>,
    #[serde(default)]
    pub systemic_cvs: Option<String>,
    #[serde(default)]
    pub systemic_cns: Option<String>,
    #[serde(default)]
    pub systemic_rs: Option<String>,
    #[serde(default)]
    pub systemic_pa: Option<String>,
    #[serde(default)]
    pub systemic_other: Option<String>,
    #[serde(default)]
    pub radiological_investigations: Vec<IpdInvestigationEntry>,
    #[serde(default)]
    pub pathological_investigations: Vec<IpdInvestigationEntry>,
    #[serde(default)]
    pub treatment_plan_medical: Option<String>,
    #[serde(default)]
    pub treatment_plan_surgical: Option<String>,
    #[serde(default)]
    pub treatment_plan_other: Option<String>,
    #[serde(default)]
    pub course_of_hospital: Option<String>,
    #[serde(default)]
    pub treatment_given_medicines: Vec<IpdDischargeMedicine>,
    #[serde(default)]
    pub diet_instructions: Option<String>,
    #[serde(default)]
    pub activity_restrictions: Option<String>,
    #[serde(default)]
    pub wound_care: Option<String>,
    #[serde(default)]
    pub follow_up_date: Option<String>,
    #[serde(default)]
    pub emergency_contact_number: Option<String>,
    #[serde(default)]
    pub emergency_warning_message: Option<String>,
    #[serde(default)]
    pub emergency_warning_signs: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ConsultationRecord {
    pub id: String,
    pub server_id: Option<String>,
    pub clinic_id: String,
    pub patient_id: String,
    pub doctor_id: String,
    pub consultation_date: String,
    pub status: String,
    pub chief_complaint: String,
    pub diagnosis: String,
    pub clinical_snapshot_json: Option<String>,
    pub sync_status: String,
    pub server_version: i32,
    pub local_version: i32,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PrescriptionRecord {
    pub id: String,
    pub server_id: Option<String>,
    pub clinic_id: String,
    pub consultation_id: String,
    pub patient_id: String,
    pub doctor_id: String,
    pub prescription_number: String,
    pub revision_number: i32,
    pub status: String,
    pub items_json: Option<String>,
    pub sync_status: String,
    pub server_version: i32,
    pub local_version: i32,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FinalizedConsultationPrescriptionResult {
    pub consultation: ConsultationRecord,
    pub prescription: PrescriptionRecord,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SyncOutboxSummary {
    pub pending_count: i64,
    pub in_flight_count: i64,
    pub synced_count: i64,
    pub conflict_count: i64,
    pub failed_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum ConflictStatus {
    Open,
    Resolved,
    Dismissed,
}

impl ConflictStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            ConflictStatus::Open => "OPEN",
            ConflictStatus::Resolved => "RESOLVED",
            ConflictStatus::Dismissed => "DISMISSED",
        }
    }

    pub fn from_str(s: &str) -> Result<Self, String> {
        match s.to_uppercase().as_str() {
            "OPEN" => Ok(ConflictStatus::Open),
            "RESOLVED" => Ok(ConflictStatus::Resolved),
            "DISMISSED" => Ok(ConflictStatus::Dismissed),
            _ => Err(format!("Unknown conflict status: '{s}'")),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncStateRecord {
    pub clinic_id: String,
    pub last_pulled_seq: i64,
    pub last_pulled_at: String,
    pub last_pushed_at: Option<String>,
    pub in_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AdviceInstructionRecord {
    pub id: String,
    pub clinic_id: String,
    pub server_id: Option<String>,
    pub text: String,
    pub is_deleted: bool,
    pub sync_status: String,
    pub server_version: i32,
    pub local_version: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SaveAdviceInstructionArgs {
    pub clinic_id: String,
    pub id: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncConflictRecord {
    pub id: String,
    pub outbox_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub server_version: i32,
    pub client_version: i32,
    pub server_payload: String,
    pub client_payload: String,
    pub conflict_reason: String,
    pub resolution_payload: Option<String>,
    pub status: String,
    pub resolved_at: Option<String>,
    pub resolution_strategy: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecryptedOutboxItem {
    pub id: String,
    pub clinic_id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub action: String,
    pub idempotency_key: String,
    pub client_version: i64,
    pub server_id: Option<String>,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncFeedChangeItem {
    pub seq: i64,
    #[serde(rename = "entityType")]
    pub entity_type: String,
    #[serde(rename = "entityId")]
    pub entity_id: String,
    #[serde(rename = "clientEntityId")]
    pub client_entity_id: Option<String>,
    pub action: String,
    pub version: i64,
    pub payload: serde_json::Value,
    #[serde(rename = "committedAt")]
    pub committed_at: String,
    #[serde(rename = "actorDoctorId")]
    pub actor_doctor_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct InvoiceItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub description: String,
    pub quantity: i64,
    pub unit_price_paise: i64,
    pub total_paise: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedBillingData {
    pub items: Vec<InvoiceItem>,
    pub notes: Option<String>,
    #[serde(default)]
    pub amount_paid_paise: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvoiceRecord {
    pub id: String,
    pub server_id: Option<String>,
    pub clinic_id: String,
    pub patient_id: String,
    pub consultation_id: Option<String>,
    pub invoice_number: String,
    pub invoice_date: String,
    pub status: String,
    pub payment_status: String,
    pub amount_paid_paise: i64,
    pub items: Vec<InvoiceItem>,
    pub subtotal_paise: i64,
    pub discount_paise: i64,
    pub tax_rate_percent: f64,
    pub tax_paise: i64,
    pub total_paise: i64,
    pub notes: Option<String>,
    pub sync_status: String,
    pub server_version: i32,
    pub local_version: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveInvoiceArgs {
    pub id: Option<String>,
    pub clinic_id: String,
    pub patient_id: String,
    pub consultation_id: Option<String>,
    pub invoice_number: String,
    pub invoice_date: String,
    pub status: Option<String>,
    pub payment_status: Option<String>,
    pub amount_paid_paise: Option<i64>,
    pub items: Vec<InvoiceItem>,
    pub discount_paise: Option<i64>,
    pub tax_rate_percent: Option<f64>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInvoicePaymentArgs {
    pub clinic_id: String,
    pub invoice_id: String,
    pub amount_paid_paise: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormularyRecord {
    pub id: String,
    pub server_id: Option<String>,
    pub clinic_id: String,
    pub name: String,
    pub active_ingredient: Option<String>,
    pub formulation: String,
    pub strength: String,
    #[serde(rename = "default_dosage", alias = "default_dose")]
    pub default_dose: Option<String>,
    pub default_route: Option<String>,
    pub default_frequency: Option<String>,
    pub default_duration: Option<String>,
    pub default_instructions: Option<String>,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveFormularyArgs {
    pub id: Option<String>,
    pub clinic_id: String,
    pub name: String,
    pub active_ingredient: Option<String>,
    pub formulation: String,
    #[serde(default)]
    pub strength: String,
    #[serde(default, alias = "default_dosage")]
    pub default_dose: Option<String>,
    pub default_route: Option<String>,
    pub default_frequency: Option<String>,
    pub default_duration: Option<String>,
    pub default_instructions: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalCatalogueStrength {
    pub ingredient: Option<String>,
    pub raw_strength: String,
    pub value: Option<f64>,
    pub unit: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalCatalogueItem {
    pub id: String,
    pub item_type: String, // "BRAND" | "GENERIC"
    pub name: String,
    pub brand_name: Option<String>,
    pub generic_name: Option<String>,
    pub product_name: Option<String>,
    pub dosage_form: Option<String>,
    pub route: Option<String>,
    pub active_ingredients_json: Option<String>,
    pub strengths_json: String,
    pub raw_strength_summary: String,
    pub is_combination: bool,
    pub is_verified: bool,
    pub source_provenance: String,
    pub cached_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveCatalogueCacheItemArgs {
    pub id: String,
    pub item_type: String,
    pub name: String,
    pub brand_name: Option<String>,
    pub generic_name: Option<String>,
    pub product_name: Option<String>,
    pub dosage_form: Option<String>,
    pub route: Option<String>,
    pub active_ingredients_json: Option<String>,
    pub strengths_json: String,
    pub raw_strength_summary: String,
    pub is_combination: bool,
    pub is_verified: bool,
    pub source_provenance: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogueCacheStats {
    pub total_items: i64,
    pub brand_count: i64,
    pub generic_count: i64,
    pub verified_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockItemInput {
    pub product_name: String,
    pub unit: String,
    pub company: String,
    pub quantity: f64,
    pub value: Option<f64>,
    pub batch_number: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockItemRecord {
    pub id: String,
    pub clinic_id: String,
    pub product_name: String,
    pub unit: String,
    pub company: String,
    pub quantity: f64,
    pub value: Option<f64>,
    pub batch_number: Option<String>,
    pub source_report: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockImportSummary {
    pub total_records: usize,
    pub successful: usize,
    pub skipped: usize,
    pub failed: usize,
    pub total_quantity: f64,
    pub total_value: f64,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StockSummaryRecord {
    pub total_products: usize,
    pub total_quantity: f64,
    pub total_value: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClinicalImportItemInput {
    pub name: String,
    pub generic_name: Option<String>,
    pub brand_name: Option<String>,
    pub composition: Option<String>,
    pub strength: String,
    pub formulation: String,
    pub dosage_form: Option<String>,
    pub route: Option<String>,
    pub manufacturer: Option<String>,
    pub category: Option<String>,
    pub pack_size: Option<String>,
    pub mrp: Option<f64>,
    pub storage_instructions: Option<String>,
    pub default_dosage: Option<String>,
    pub default_frequency: Option<String>,
    pub default_duration: Option<String>,
    pub default_instructions: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClinicalImportBatchInput {
    pub clinic_id: String,
    pub doctor_id: Option<String>,
    pub file_name: String,
    pub items: Vec<ClinicalImportItemInput>,
    pub total_rows: usize,
    pub invalid_rows: usize,
    pub allow_update: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClinicalImportSummary {
    pub batch_id: String,
    pub file_name: String,
    pub total_rows: usize,
    pub valid_rows: usize,
    pub invalid_rows: usize,
    pub imported_rows: usize,
    pub skipped_rows: usize,
    pub status: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClinicalImportBatchRecord {
    pub id: String,
    pub clinic_id: String,
    pub doctor_id: Option<String>,
    pub file_name: String,
    pub total_rows: i64,
    pub valid_rows: i64,
    pub invalid_rows: i64,
    pub imported_rows: i64,
    pub skipped_rows: i64,
    pub status: String,
    pub created_at: String,
    pub rolled_back_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClinicalMedicineRecord {
    pub id: String,
    pub server_id: Option<String>,
    pub clinic_id: String,
    pub batch_id: Option<String>,
    pub name: String,
    pub generic_name: Option<String>,
    pub brand_name: Option<String>,
    pub composition: Option<String>,
    pub strength: String,
    pub formulation: String,
    pub dosage_form: Option<String>,
    pub route: Option<String>,
    pub manufacturer: Option<String>,
    pub category: Option<String>,
    pub pack_size: Option<String>,
    pub mrp: Option<f64>,
    pub storage_instructions: Option<String>,
    pub default_dosage: Option<String>,
    pub default_frequency: Option<String>,
    pub default_duration: Option<String>,
    pub default_instructions: Option<String>,
    pub is_active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveClinicalMedicineArgs {
    pub id: Option<String>,
    pub clinic_id: String,
    pub name: String,
    pub generic_name: Option<String>,
    pub brand_name: Option<String>,
    pub composition: Option<String>,
    pub strength: String,
    pub formulation: String,
    pub dosage_form: Option<String>,
    pub route: Option<String>,
    pub manufacturer: Option<String>,
    pub category: Option<String>,
    pub pack_size: Option<String>,
    pub mrp: Option<f64>,
    pub storage_instructions: Option<String>,
    pub default_dosage: Option<String>,
    pub default_frequency: Option<String>,
    pub default_duration: Option<String>,
    pub default_instructions: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PatientsPageQueryArgs {
    pub clinic_id: String,
    pub query: Option<String>,
    pub gender: Option<String>,
    #[serde(default)]
    pub care_type: Option<String>,
    pub sort: Option<String>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PatientsPageResult {
    pub items: Vec<PatientRecord>,
    pub total: i64,
    pub clinic_total: i64,
    pub limit: usize,
    pub offset: usize,
    pub has_more: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DashboardRecentConsultation {
    pub id: String,
    pub patient_id: String,
    pub consultation_date: String,
    pub updated_at: String,
    pub status: String,
    pub chief_complaint: String,
    pub diagnosis: String,
    pub patient: Option<PatientRecord>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DashboardSummaryRecord {
    pub total_patients: i64,
    pub seen_today: i64,
    #[serde(default)]
    pub opd_today: i64,
    pub allergy_records: i64,
    pub recorded_conditions: i64,
    #[serde(default)]
    pub active_ipd_admissions: i64,
    pub recent_consultations: Vec<DashboardRecentConsultation>,
    pub recent_patients: Vec<PatientRecord>,
}





pub fn has_genuine_allergy_entries(allergies: &[String]) -> bool {
    const NON_OR_UNKNOWN: &[&str] = &[
        "na",
        "n/a",
        "n.a.",
        "n.a",
        "nil",
        "none",
        "no",
        "nothing",
        "not applicable",
        "not-applicable",
        "nkda",
        "n.k.d.a.",
        "n.k.d.a",
        "nka",
        "n.k.a.",
        "n.k.a",
        "no known allergies",
        "no known drug allergies",
        "no allergy",
        "no allergies",
        "-",
        "–",
        "—",
        "not known",
        "not mentioned",
        "not specified",
        "unknown",
        "unspecified",
        "not recorded",
    ];

    allergies.iter().any(|entry| {
        entry.split(',').any(|token| {
            let trimmed = token.trim().to_lowercase();
            if trimmed.is_empty() {
                return false;
            }
            let normalized = trimmed
                .replace(['\u{2013}', '\u{2014}'], "-")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let stripped = normalized.trim_end_matches('.').trim();
            !NON_OR_UNKNOWN.contains(&normalized.as_str())
                && !NON_OR_UNKNOWN.contains(&stripped)
        })
    })
}

pub fn parse_sequential_patient_id_code(code: &str) -> Option<u32> {
    let trimmed = code.trim();
    let (prefix, num_str) = trimmed.split_once('-')?;
    if prefix.len() != 3 || num_str.len() != 4 {
        return None;
    }
    let bytes = prefix.as_bytes();
    if !bytes.iter().all(|b| b.is_ascii_uppercase()) {
        return None;
    }
    let num: u32 = num_str.parse().ok()?;
    if !(1..=9999).contains(&num) {
        return None;
    }
    let p0 = (bytes[0] - b'A') as u32;
    let p1 = (bytes[1] - b'A') as u32;
    let p2 = (bytes[2] - b'A') as u32;
    Some((p0 * 676 + p1 * 26 + p2) * 9999 + num)
}
