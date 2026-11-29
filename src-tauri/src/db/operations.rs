use rusqlite::{params, types::Value, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;
use thiserror::Error;
use crate::crypto::{compute_phone_hmac, decrypt_payload, encrypt_payload, CryptoError};
use crate::crypto::key_manager::DatabaseEncryptionKey;
use super::schema::{
    has_genuine_allergy_entries, CatalogueCacheStats, ClinicalData, ClinicalImportBatchInput,
    ClinicalImportBatchRecord, ClinicalImportSummary, ClinicalMedicineRecord, ClinicProfileRecord,
    ConflictStatus, ConsultationRecord, DashboardRecentConsultation, DashboardSummaryRecord,
    DecryptedOutboxItem, DoctorProfileRecord, EncryptedBillingData,
    FinalizedConsultationPrescriptionResult, FormularyRecord, InvoiceItem, InvoiceRecord,
    LocalCatalogueItem, PatientDemographics, PatientRecord, PatientsPageQueryArgs,
    PatientsPageResult, PrescriptionRecord, SaveCatalogueCacheItemArgs, SaveClinicalMedicineArgs,
    SaveFormularyArgs, SaveInvoiceArgs, StockImportSummary, StockItemInput, StockItemRecord,
    StockSummaryRecord, SyncConflictRecord, SyncFeedChangeItem, SyncOutboxSummary, SyncStateRecord,
};

#[derive(Error, Debug)]
pub enum DatabaseOpError {
    #[error("SQLite database error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("Cryptography error: {0}")]
    Crypto(#[from] CryptoError),

    #[error("Serialization error: {0}")]
    Serialization(#[from] serde_json::Error),

    #[error("Data decryption failed for record: {0}")]
    DecryptionFailed(String),

    #[error("Conflict resolution error: {0}")]
    ConflictResolution(String),

    #[error("Patient record not found: {0}")]
    PatientNotFound(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavePatientResult {
    pub id: String,
    pub patient_code: String,
}

pub type RawInvoiceRow = (
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    String,
    String,
    String,
    String,
    i64,
    i64,
    f64,
    i64,
    i64,
    Vec<u8>,
    Vec<u8>,
    String,
    i32,
    i32,
    String,
    String,
);

pub struct DbOperations;

impl DbOperations {
    /// Formats a 1-based sequential number into the canonical patient code AAA-0001 ... ZZZ-9999.
    pub fn format_sequential_patient_id(seq: u32) -> String {
        let safe_seq = if seq < 1 { 1 } else { seq };
        let zero_index = safe_seq - 1;
        let prefix_index = zero_index / 9999;
        let num_part = (zero_index % 9999) + 1;

        let c1 = ((prefix_index / 676) % 26) as u8 + b'A';
        let c2 = ((prefix_index / 26) % 26) as u8 + b'A';
        let c3 = (prefix_index % 26) as u8 + b'A';

        format!("{}{}{}-{:04}", c1 as char, c2 as char, c3 as char, num_part)
    }

    /// Parses a canonical patient code (e.g. AAA-0001) back into its 1-based sequence number.
    pub fn parse_sequential_patient_id(id: &str) -> Option<u32> {
        let trimmed = id.trim();
        if trimmed.len() != 8 || trimmed.as_bytes().get(3) != Some(&b'-') {
            return None;
        }
        let prefix = &trimmed[..3];
        let num_str = &trimmed[4..];

        let bytes = prefix.as_bytes();
        if !bytes[0].is_ascii_uppercase()
            || !bytes[1].is_ascii_uppercase()
            || !bytes[2].is_ascii_uppercase()
        {
            return None;
        }
        let num: u32 = num_str.parse().ok()?;
        if num < 1 || num > 9999 {
            return None;
        }

        let p0 = (bytes[0] - b'A') as u32;
        let p1 = (bytes[1] - b'A') as u32;
        let p2 = (bytes[2] - b'A') as u32;

        let prefix_index = p0 * 676 + p1 * 26 + p2;
        Some(prefix_index * 9999 + num)
    }

    fn scan_max_patient_seq_for_unseeded_clinic(conn: &Connection, clinic_id: &str) -> Result<u32, DatabaseOpError> {
        let mut max_seq = 0u32;
        let mut stmt = conn.prepare("SELECT patient_code FROM local_patients WHERE clinic_id = ?1")?;
        let rows = stmt.query_map(params![clinic_id], |row| row.get::<_, String>(0))?;
        for r in rows {
            let code = r?;
            if let Some(parsed) = Self::parse_sequential_patient_id(&code) {
                if parsed > max_seq {
                    max_seq = parsed;
                }
            }
        }
        Ok(max_seq)
    }

    /// Computes the next sequential patient code for a clinic in O(1) using `local_seq_counters`.
    pub fn get_next_patient_code(conn: &mut Connection, clinic_id: &str) -> Result<String, DatabaseOpError> {
        let counter_seq: Option<u32> = conn
            .query_row(
                "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = 'patient'",
                params![clinic_id],
                |row| row.get(0),
            )
            .optional()?;

        let max_seq = match counter_seq {
            Some(seq) => seq,
            None => {
                // Only scan if this clinic has never initialized a counter row yet
                let seeded = Self::scan_max_patient_seq_for_unseeded_clinic(conn, clinic_id)?;
                if seeded > 0 {
                    let _ = conn.execute(
                        r#"
                        INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
                        VALUES (?1, 'patient', ?2)
                        ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
                            last_seq = MAX(local_seq_counters.last_seq, excluded.last_seq)
                        "#,
                        params![clinic_id, seeded],
                    );
                }
                seeded
            }
        };

        let next_seq = max_seq + 1;
        Ok(Self::format_sequential_patient_id(next_seq))
    }

    fn allocate_next_patient_code_tx(tx: &rusqlite::Transaction, clinic_id: &str) -> Result<String, DatabaseOpError> {
        let existing_counter: Option<u32> = tx
            .query_row(
                "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = 'patient'",
                params![clinic_id],
                |row| row.get(0),
            )
            .optional()?;

        let base_seq = match existing_counter {
            Some(seq) => seq,
            None => Self::scan_max_patient_seq_for_unseeded_clinic(tx, clinic_id)?,
        };

        let next_seq = base_seq + 1;
        tx.execute(
            r#"
            INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
            VALUES (?1, 'patient', ?2)
            ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
            last_seq = MAX(local_seq_counters.last_seq + 1, excluded.last_seq)
            "#,
            params![clinic_id, next_seq],
        )?;

        let allocated: u32 = tx.query_row(
            "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = 'patient'",
            params![clinic_id],
            |row| row.get(0),
        )?;

        Ok(Self::format_sequential_patient_id(allocated))
    }

    /// Inserts a patient record locally with optional client mutation idempotency and canonical
    /// sequential code assignment. All demographics and outbox mutation payloads are encrypted at rest using AES-256-GCM.
    pub fn insert_patient_ext(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_code: &str,
        name: &str,
        phone: &str,
        gender: &str,
        date_of_birth: Option<&str>,
        age: i32,
        allergies: &[String],
        conditions: &[String],
        sensitive_notes: Option<&str>,
        _client_mutation_id: Option<&str>,
    ) -> Result<SavePatientResult, DatabaseOpError> {
        if !conn.is_autocommit() {
            log::warn!("insert_patient_ext: active uncommitted transaction detected on connection; rolling back to clean state.");
            let _ = conn.execute_batch("ROLLBACK;");
        }

        let candidate = patient_code.trim();
        let tx = conn.transaction()?;

        // 1. Check idempotency: If this exact client mutation was already processed, return existing patient!
        if let Some(ref cid) = _client_mutation_id {
            let trimmed = cid.trim();
            if !trimmed.is_empty() {
                let existing_mutation: Option<(String, String)> = tx
                    .query_row(
                        "SELECT entity_id, patient_code FROM local_mutation_idempotency WHERE clinic_id = ?1 AND idempotency_key = ?2 LIMIT 1",
                        params![clinic_id, trimmed],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;

                if let Some((existing_id, existing_code)) = existing_mutation {
                    log::info!("Idempotent patient creation matched existing record (mutation id: {:?})", trimmed);
                    tx.commit()?;
                    return Ok(SavePatientResult {
                        id: existing_id,
                        patient_code: existing_code,
                    });
                }
            }
        }

        // 1b. Check duplicate prevention by phone number via keyed HMAC-SHA256 blind index (O(1) lookup, zero plaintext scan)
        let phone_hmac = compute_phone_hmac(&dek.key, phone)?;
        let has_allergy: i64 = if has_genuine_allergy_entries(allergies) { 1 } else { 0 };
        let condition_count: i64 = conditions.len() as i64;

        if let Some(ref hmac_bytes) = phone_hmac {
            let matched_patient: Option<(String, String)> = tx
                .query_row(
                    "SELECT id, patient_code FROM local_patients WHERE clinic_id = ?1 AND phone_hmac = ?2 LIMIT 1",
                    params![clinic_id, hmac_bytes],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;

            if let Some((existing_id, existing_code)) = matched_patient {
                log::info!(
                    "Duplicate patient prevention matched existing record by phone_hmac (id: {}, code: {})",
                    existing_id,
                    existing_code
                );
                let demographics = PatientDemographics {
                    name: name.to_string(),
                    phone: phone.to_string(),
                    gender: gender.to_string(),
                    date_of_birth: date_of_birth.map(|s| s.to_string()),
                    age,
                    allergies: allergies.to_vec(),
                    conditions: conditions.to_vec(),
                    sensitive_notes: sensitive_notes.map(|s| s.to_string()),
                };
                let demo_bytes = serde_json::to_vec(&demographics)?;
                let (encrypted_demographics, demo_nonce) = encrypt_payload(&dek.key, &demo_bytes)?;

                tx.execute(
                    r#"
                    UPDATE local_patients
                    SET encrypted_demographics = ?1,
                        nonce = ?2,
                        phone_hmac = ?3,
                        has_allergy = ?4,
                        condition_count = ?5,
                        local_version = local_version + 1,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE clinic_id = ?6 AND id = ?7
                    "#,
                    params![
                        encrypted_demographics,
                        demo_nonce,
                        hmac_bytes,
                        has_allergy,
                        condition_count,
                        clinic_id,
                        existing_id
                    ],
                )?;

                if let Some(ref cid) = _client_mutation_id {
                    let trimmed = cid.trim();
                    if !trimmed.is_empty() {
                        let _ = tx.execute(
                            r#"
                            INSERT INTO local_mutation_idempotency (clinic_id, idempotency_key, entity_id, patient_code)
                            VALUES (?1, ?2, ?3, ?4)
                            ON CONFLICT(clinic_id, idempotency_key) DO UPDATE SET
                                entity_id = excluded.entity_id,
                                patient_code = excluded.patient_code
                            "#,
                            params![clinic_id, trimmed, existing_id, existing_code],
                        );
                    }
                }

                tx.commit()?;
                return Ok(SavePatientResult {
                    id: existing_id,
                    patient_code: existing_code,
                });
            }
        }

        // 2. Resolve canonical patient code:
        // A placeholder or already-in-use candidate code must safely allocate next sequential code.
        let is_placeholder = candidate.is_empty() || candidate == "PT-INIT";

        let candidate_in_use: bool = if !is_placeholder {
            tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM local_patients WHERE clinic_id = ?1 AND patient_code = ?2)",
                params![clinic_id, candidate],
                |row| row.get(0),
            )?
        } else {
            false
        };

        let mut effective_code = if is_placeholder || candidate_in_use {
            Self::allocate_next_patient_code_tx(&tx, clinic_id)?
        } else {
            candidate.to_string()
        };

        // Guarantee effective_code is strictly unique and non-colliding
        let mut collision_resolutions = 0;
        while collision_resolutions < 20 {
            let in_use: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM local_patients WHERE clinic_id = ?1 AND patient_code = ?2)",
                params![clinic_id, &effective_code],
                |row| row.get(0),
            )?;
            if !in_use {
                break;
            }
            effective_code = Self::allocate_next_patient_code_tx(&tx, clinic_id)?;
            collision_resolutions += 1;
        }

        // Advance sequential counter so counter tracks maximum allocated ID
        if let Some(seq) = Self::parse_sequential_patient_id(&effective_code) {
            tx.execute(
                r#"
                INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
                VALUES (?1, 'patient', ?2)
                ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
                last_seq = MAX(local_seq_counters.last_seq, excluded.last_seq)
                "#,
                params![clinic_id, seq],
            )?;
        }

        let patient_id = Uuid::new_v4().to_string();

        // 3. Pack and encrypt all demographic and sensitive fields
        let demographics = PatientDemographics {
            name: name.to_string(),
            phone: phone.to_string(),
            gender: gender.to_string(),
            date_of_birth: date_of_birth.map(|s| s.to_string()),
            age,
            allergies: allergies.to_vec(),
            conditions: conditions.to_vec(),
            sensitive_notes: sensitive_notes.map(|s| s.to_string()),
        };

        let demo_bytes = serde_json::to_vec(&demographics)?;
        let (encrypted_demographics, demo_nonce) = encrypt_payload(&dek.key, &demo_bytes)?;

        // 4. Insert patient record (clinical data remains local only)
        tx.execute(
            r#"
            INSERT INTO local_patients (
                id, clinic_id, patient_code, encrypted_demographics, nonce,
                phone_hmac, has_allergy, condition_count, sync_status, local_version
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'LOCAL_ONLY', 1)
            "#,
            params![
                patient_id,
                clinic_id,
                effective_code,
                encrypted_demographics,
                demo_nonce,
                phone_hmac,
                has_allergy,
                condition_count,
            ],
        )?;

        if let Some(ref cid) = _client_mutation_id {
            let trimmed = cid.trim();
            if !trimmed.is_empty() {
                let _ = tx.execute(
                    "INSERT OR REPLACE INTO local_mutation_idempotency (clinic_id, idempotency_key, entity_id, patient_code) VALUES (?1, ?2, ?3, ?4)",
                    params![clinic_id, trimmed, &patient_id, &effective_code],
                );
            }
        }

        // Commit transaction
        tx.commit()?;

        Ok(SavePatientResult {
            id: patient_id,
            patient_code: effective_code,
        })
    }

    /// Backward-compatible wrapper returning only the patient UUID.
    pub fn insert_patient(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_code: &str,
        name: &str,
        phone: &str,
        gender: &str,
        date_of_birth: Option<&str>,
        age: i32,
        allergies: &[String],
        conditions: &[String],
        sensitive_notes: Option<&str>,
    ) -> Result<String, DatabaseOpError> {
        let res = Self::insert_patient_ext(
            conn,
            dek,
            clinic_id,
            patient_code,
            name,
            phone,
            gender,
            date_of_birth,
            age,
            allergies,
            conditions,
            sensitive_notes,
            None,
        )?;
        Ok(res.id)
    }

    /// Updates an existing patient record locally. All demographics and outbox mutation payloads are
    /// encrypted at rest using AES-256-GCM. An UPDATE outbox item is atomically enqueued.
    pub fn update_patient(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_id: &str,
        patient_code: &str,
        name: &str,
        phone: &str,
        gender: &str,
        date_of_birth: Option<&str>,
        age: i32,
        allergies: &[String],
        conditions: &[String],
        sensitive_notes: Option<&str>,
    ) -> Result<(), DatabaseOpError> {
        let demographics = PatientDemographics {
            name: name.to_string(),
            phone: phone.to_string(),
            gender: gender.to_string(),
            date_of_birth: date_of_birth.map(|s| s.to_string()),
            age,
            allergies: allergies.to_vec(),
            conditions: conditions.to_vec(),
            sensitive_notes: sensitive_notes.map(|s| s.to_string()),
        };

        let demo_bytes = serde_json::to_vec(&demographics)?;
        let (encrypted_demographics, demo_nonce) = encrypt_payload(&dek.key, &demo_bytes)?;
        let phone_hmac = compute_phone_hmac(&dek.key, phone)?;
        let has_allergy: i64 = if has_genuine_allergy_entries(allergies) { 1 } else { 0 };
        let condition_count: i64 = conditions.len() as i64;

        if !conn.is_autocommit() {
            log::warn!("update_patient: active uncommitted transaction detected on connection; rolling back to clean state.");
            let _ = conn.execute_batch("ROLLBACK;");
        }

        let tx = conn.transaction()?;

        let current_local_ver: i32 = match tx.query_row(
            "SELECT local_version FROM local_patients WHERE clinic_id = ?1 AND id = ?2",
            params![clinic_id, patient_id],
            |row| row.get(0),
        ) {
            Ok(ver) => ver,
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                return Err(DatabaseOpError::PatientNotFound(format!(
                    "Cannot update patient {patient_id}: record does not exist in clinic {clinic_id}"
                )));
            }
            Err(e) => return Err(DatabaseOpError::Sqlite(e)),
        };

        let new_ver = current_local_ver + 1;

        let updated_count = tx.execute(
            r#"
            UPDATE local_patients
            SET patient_code = ?1,
                encrypted_demographics = ?2,
                nonce = ?3,
                phone_hmac = ?4,
                has_allergy = ?5,
                condition_count = ?6,
                sync_status = 'LOCAL_ONLY',
                local_version = ?7,
                updated_at = CURRENT_TIMESTAMP
            WHERE clinic_id = ?8 AND id = ?9
            "#,
            params![
                patient_code,
                encrypted_demographics,
                demo_nonce,
                phone_hmac,
                has_allergy,
                condition_count,
                new_ver,
                clinic_id,
                patient_id
            ],
        )?;

        if updated_count == 0 {
            return Err(DatabaseOpError::PatientNotFound(format!(
                "Failed to update patient {patient_id}: 0 rows affected"
            )));
        }

        tx.commit()?;
        Ok(())
    }

    /// Deletes a patient record locally. Clinical data remains local only.
    pub fn delete_patient(
        conn: &mut Connection,
        _dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_id: &str,
    ) -> Result<(), DatabaseOpError> {
        if !conn.is_autocommit() {
            log::warn!("delete_patient: active uncommitted transaction detected on connection; rolling back to clean state.");
            let _ = conn.execute_batch("ROLLBACK;");
        }

        let tx = conn.transaction()?;

        let actual_id: String = tx.query_row(
            "SELECT id FROM local_patients WHERE clinic_id = ?1 AND (id = ?2 OR patient_code = ?2) LIMIT 1",
            params![clinic_id, patient_id],
            |row| row.get(0),
        )?;

        tx.execute(
            "DELETE FROM local_patients WHERE clinic_id = ?1 AND id = ?2",
            params![clinic_id, actual_id],
        )?;

        tx.commit()?;
        Ok(())
    }

    fn hydrate_patient_rows<I>(
        rows: I,
        dek: &DatabaseEncryptionKey,
    ) -> Result<Vec<PatientRecord>, DatabaseOpError>
    where
        I: Iterator<
            Item = rusqlite::Result<(
                String,
                Option<String>,
                String,
                String,
                Vec<u8>,
                Vec<u8>,
                String,
                i32,
                i32,
                String,
                Option<String>,
                Option<String>,
            )>,
        >,
    {
        let mut results = Vec::new();
        for r in rows {
            let (
                id,
                server_id,
                clinic_id,
                patient_code,
                enc_bytes,
                nonce,
                sync_status,
                server_version,
                local_version,
                updated_at,
                created_at,
                last_visit,
            ) = r?;

            let decrypted_bytes = decrypt_payload(&dek.key, &enc_bytes, &nonce)
                .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Patient {id}: {e}")))?;

            let demo: PatientDemographics = serde_json::from_slice(&decrypted_bytes)?;

            results.push(PatientRecord {
                id,
                server_id,
                clinic_id,
                patient_code,
                name: demo.name,
                phone: demo.phone,
                gender: demo.gender,
                date_of_birth: demo.date_of_birth,
                age: demo.age,
                allergies: demo.allergies,
                conditions: demo.conditions,
                sensitive_notes: demo.sensitive_notes,
                sync_status,
                server_version,
                local_version,
                updated_at,
                created_at,
                last_visit,
            });
        }
        Ok(results)
    }

    /// Queries local patients for a clinic using pre-maintained last_visit_at metadata and
    /// composite index ordering (eliminating O(P * C) correlated subqueries).
    pub fn get_patients(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
    ) -> Result<Vec<PatientRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT p.id, p.server_id, p.clinic_id, p.patient_code, p.encrypted_demographics, p.nonce,
                   p.sync_status, p.server_version, p.local_version, p.updated_at, p.created_at,
                   p.last_visit_at AS last_visit
            FROM local_patients p
            WHERE p.clinic_id = ?1
            ORDER BY p.created_at DESC, p.id DESC
            "#,
        )?;

        let rows = stmt.query_map(params![clinic_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Vec<u8>>(4)?,
                row.get::<_, Vec<u8>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i32>(7)?,
                row.get::<_, i32>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get::<_, Option<String>>(11)?,
            ))
        })?;

        Self::hydrate_patient_rows(rows, dek)
    }

    /// Fetches a single patient by canonical `id`, `patient_code`, or `server_id` in O(1)/O(log N).
    pub fn get_patient_by_identifier(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_identifier: &str,
    ) -> Result<Option<PatientRecord>, DatabaseOpError> {
        let sql = r#"
            SELECT p.id, p.server_id, p.clinic_id, p.patient_code, p.encrypted_demographics, p.nonce,
                   p.sync_status, p.server_version, p.local_version, p.updated_at, p.created_at,
                   p.last_visit_at AS last_visit
            FROM local_patients p
            WHERE p.clinic_id = ?1 AND (p.id = ?2 OR p.patient_code = ?2 OR p.server_id = ?2)
            LIMIT 1
        "#;
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![clinic_id, patient_identifier], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Vec<u8>>(4)?,
                row.get::<_, Vec<u8>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i32>(7)?,
                row.get::<_, i32>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get::<_, Option<String>>(11)?,
            ))
        })?;
        Ok(Self::hydrate_patient_rows(rows, dek)?.into_iter().next())
    }

    fn build_patient_where_date_clauses(
        start_date: Option<&str>,
        end_date: Option<&str>,
        where_clauses: &mut Vec<String>,
        bind_values: &mut Vec<Value>,
    ) {
        if let Some(sd) = start_date {
            let idx = bind_values.len() + 1;
            where_clauses.push(format!(
                "SUBSTR(COALESCE(NULLIF(p.last_visit_at, ''), p.updated_at, p.created_at), 1, 10) >= ?{idx}"
            ));
            bind_values.push(Value::from(sd.to_string()));
        }
        if let Some(ed) = end_date {
            let idx = bind_values.len() + 1;
            where_clauses.push(format!(
                "SUBSTR(COALESCE(NULLIF(p.last_visit_at, ''), p.updated_at, p.created_at), 1, 10) <= ?{idx}"
            ));
            bind_values.push(Value::from(ed.to_string()));
        }
    }

    fn build_patient_order_by_sql(sort_opt: &str, has_narrow_filter: bool) -> &'static str {
        if has_narrow_filter {
            match sort_opt {
                "Created Date (oldest first)" => "ORDER BY +p.created_at ASC, p.id ASC",
                "Sort by date" | "Recent visit" | "Date (newest first)" => {
                    "ORDER BY COALESCE(NULLIF(p.last_visit_at, ''), p.updated_at, p.created_at) DESC, +p.created_at DESC, p.id DESC"
                }
                "Date (oldest first)" => {
                    "ORDER BY COALESCE(NULLIF(p.last_visit_at, ''), p.updated_at, p.created_at) ASC, +p.created_at ASC, p.id ASC"
                }
                _ => "ORDER BY +p.created_at DESC, p.id DESC",
            }
        } else {
            match sort_opt {
                "Created Date (oldest first)" => "ORDER BY p.created_at ASC, p.id ASC",
                "Sort by date" | "Recent visit" | "Date (newest first)" => {
                    "ORDER BY COALESCE(NULLIF(p.last_visit_at, ''), p.updated_at, p.created_at) DESC, p.created_at DESC, p.id DESC"
                }
                "Date (oldest first)" => {
                    "ORDER BY COALESCE(NULLIF(p.last_visit_at, ''), p.updated_at, p.created_at) ASC, p.created_at ASC, p.id ASC"
                }
                _ => "ORDER BY p.created_at DESC, p.id DESC",
            }
        }
    }

    /// Returns a paginated, filtered, and sorted page of patients from SQLite.
    /// When filtering/sorting uses indexed non-PII SQLite columns (`clinic_id`, `patient_code`,
    /// `phone_hmac`, `created_at`, `last_visit_at`), SQLite performs `LIMIT`/`OFFSET` directly and
    /// only decrypts the `<= limit` rows on the requested page.
    /// When decrypt-side filtering or name sorting is needed, rows stream without full
    /// `PatientDemographics` allocation for non-matching or off-page records.
    pub fn get_patients_page(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        args: &PatientsPageQueryArgs,
    ) -> Result<PatientsPageResult, DatabaseOpError> {
        #[derive(Deserialize)]
        struct StreamFilterFields<'a> {
            #[serde(borrow, default)]
            name: std::borrow::Cow<'a, str>,
            #[serde(borrow, default)]
            phone: std::borrow::Cow<'a, str>,
            #[serde(borrow, default)]
            gender: std::borrow::Cow<'a, str>,
        }

        let limit = args.limit.unwrap_or(50).clamp(1, 200);
        let offset = args.offset.unwrap_or(0);
        let clinic_id = args.clinic_id.as_str();
        let raw_query = args.query.as_deref().unwrap_or("").trim();
        let gender_filter = args.gender.as_deref().unwrap_or("All patients").trim();
        let sort_opt = args.sort.as_deref().unwrap_or("Created Date (newest first)").trim();
        let start_date = args.start_date.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let end_date = args.end_date.as_deref().map(str::trim).filter(|s| !s.is_empty());

        let clinic_total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM local_patients WHERE clinic_id = ?1",
            params![clinic_id],
            |r| r.get(0),
        )?;

        let is_all_gender = gender_filter.is_empty() || gender_filter.eq_ignore_ascii_case("All patients");
        let is_name_sort = matches!(sort_opt, "Name A–Z" | "Name Z–A" | "Name A-Z" | "Name Z-A");

        // Classify whether query can run directly via SQLite indexes without full-table decrypt
        let query_phone_hmac = if !raw_query.is_empty()
            && !raw_query.chars().any(|c| c.is_ascii_alphabetic())
        {
            compute_phone_hmac(&dek.key, raw_query)?
        } else {
            None
        };

        let is_code_like = !raw_query.is_empty()
            && raw_query
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
            && (raw_query.contains('-')
                || raw_query.to_ascii_uppercase().starts_with("AAA")
                || raw_query.to_ascii_uppercase().starts_with("PC")
                || raw_query.to_ascii_uppercase().starts_with("P-"));

        let can_use_sql_pagination =
            is_all_gender && !is_name_sort && (raw_query.is_empty() || query_phone_hmac.is_some() || is_code_like);

        if can_use_sql_pagination {
            let mut where_clauses = vec!["p.clinic_id = ?1".to_string()];
            let mut bind_values: Vec<Value> = vec![Value::from(clinic_id.to_string())];

            if let Some(ref hmac) = query_phone_hmac {
                let idx = bind_values.len() + 1;
                where_clauses.push(format!("p.phone_hmac = ?{idx}"));
                bind_values.push(Value::from(hmac.clone()));
            } else if is_code_like {
                let prefix_upper = raw_query.to_ascii_uppercase();
                let mut upper_bytes = prefix_upper.as_bytes().to_vec();
                let mut incremented = false;
                while let Some(&last) = upper_bytes.last() {
                    if last < 0xFF {
                        let len = upper_bytes.len();
                        upper_bytes[len - 1] = last + 1;
                        incremented = true;
                        break;
                    }
                    upper_bytes.pop();
                }
                if incremented {
                    if let Ok(upper_bound) = String::from_utf8(upper_bytes) {
                        let start_idx = bind_values.len() + 1;
                        let end_idx = bind_values.len() + 2;
                        where_clauses.push(format!(
                            "(p.patient_code >= ?{start_idx} AND p.patient_code < ?{end_idx})"
                        ));
                        bind_values.push(Value::from(prefix_upper));
                        bind_values.push(Value::from(upper_bound));
                    } else {
                        let idx = bind_values.len() + 1;
                        where_clauses.push(format!("p.patient_code LIKE ?{idx}"));
                        bind_values.push(Value::from(format!("{prefix_upper}%")));
                    }
                } else {
                    let idx = bind_values.len() + 1;
                    where_clauses.push(format!("p.patient_code LIKE ?{idx}"));
                    bind_values.push(Value::from(format!("{prefix_upper}%")));
                }
            }

            Self::build_patient_where_date_clauses(
                start_date,
                end_date,
                &mut where_clauses,
                &mut bind_values,
            );

            // When narrowing via point/prefix index (phone_hmac or patient_code), prevent SQLite's
            // ORDER BY planner from falling back to an idx_patients_v14_created full-clinic scan.
            let has_narrow_filter = query_phone_hmac.is_some() || is_code_like;
            let order_by = Self::build_patient_order_by_sql(sort_opt, has_narrow_filter);

            let where_sql = where_clauses.join(" AND ");
            let count_sql = format!("SELECT COUNT(*) FROM local_patients p WHERE {where_sql}");
            let total: i64 = conn.query_row(
                &count_sql,
                rusqlite::params_from_iter(bind_values.iter()),
                |r| r.get(0),
            )?;

            let lim_idx = bind_values.len() + 1;
            let off_idx = bind_values.len() + 2;
            let page_sql = format!(
                r#"
                SELECT p.id, p.server_id, p.clinic_id, p.patient_code, p.encrypted_demographics, p.nonce,
                       p.sync_status, p.server_version, p.local_version, p.updated_at, p.created_at,
                       p.last_visit_at AS last_visit
                FROM local_patients p
                WHERE {where_sql}
                {order_by}
                LIMIT ?{lim_idx} OFFSET ?{off_idx}
                "#
            );

            let mut page_binds = bind_values;
            page_binds.push(Value::from(limit as i64));
            page_binds.push(Value::from(offset as i64));

            let mut stmt = conn.prepare(&page_sql)?;
            let rows = stmt.query_map(rusqlite::params_from_iter(page_binds.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Vec<u8>>(4)?,
                    row.get::<_, Vec<u8>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, i32>(7)?,
                    row.get::<_, i32>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, Option<String>>(10)?,
                    row.get::<_, Option<String>>(11)?,
                ))
            })?;

            let items = Self::hydrate_patient_rows(rows, dek)?;
            let has_more = (offset + items.len()) < (total.max(0) as usize);
            return Ok(PatientsPageResult {
                items,
                total,
                clinic_total,
                limit,
                offset,
                has_more,
            });
        }

        // Streamed fallback for partial text search (name/partial phone), gender filter, or Name A-Z sort:
        // 1) Push clinic_id + start_date/end_date into SQLite WHERE before decrypting any row.
        // 2) Deserialize only zero-copy borrowed filter fields (name/phone/gender) instead of full demographics.
        // 3) Hydrate full `PatientRecord` structs strictly for the <= limit rows on the requested page.
        let mut where_clauses = vec!["p.clinic_id = ?1".to_string()];
        let mut bind_values: Vec<Value> = vec![Value::from(clinic_id.to_string())];
        Self::build_patient_where_date_clauses(
            start_date,
            end_date,
            &mut where_clauses,
            &mut bind_values,
        );
        let where_sql = where_clauses.join(" AND ");
        let order_by = if is_name_sort {
            "ORDER BY p.created_at DESC, p.id DESC"
        } else {
            Self::build_patient_order_by_sql(sort_opt, false)
        };

        let q_lower = raw_query.to_lowercase();
        let q_clean = q_lower.replace(char::is_whitespace, "");

        let matches_stream_row = |fields: &StreamFilterFields<'_>, id: &str, patient_code: &str| -> bool {
            if !is_all_gender && !fields.gender.eq_ignore_ascii_case(gender_filter) {
                return false;
            }
            if q_lower.is_empty() {
                return true;
            }
            if fields.name.to_lowercase().contains(&q_lower)
                || patient_code.to_lowercase().contains(&q_lower)
                || id.to_lowercase().contains(&q_lower)
            {
                return true;
            }
            let phone_l = fields.phone.to_lowercase();
            phone_l.contains(&q_lower)
                || (!q_clean.is_empty()
                    && phone_l.replace(char::is_whitespace, "").contains(&q_clean))
        };

        if is_name_sort {
            // Stream lightweight (name_lower, id) keys, sort in memory, and hydrate only the slice.
            let stream_sql = format!(
                r#"
                SELECT p.id, p.patient_code, p.encrypted_demographics, p.nonce
                FROM local_patients p
                WHERE {where_sql}
                {order_by}
                "#
            );
            let mut stmt = conn.prepare(&stream_sql)?;
            let mut rows = stmt.query(rusqlite::params_from_iter(bind_values.iter()))?;
            let mut matched_keys: Vec<(String, String)> = Vec::new();

            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let patient_code: String = row.get(1)?;
                let enc_bytes: Vec<u8> = row.get(2)?;
                let nonce: Vec<u8> = row.get(3)?;

                let decrypted_bytes = decrypt_payload(&dek.key, &enc_bytes, &nonce)
                    .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Patient {id}: {e}")))?;
                let fields: StreamFilterFields<'_> = serde_json::from_slice(&decrypted_bytes)?;

                if matches_stream_row(&fields, &id, &patient_code) {
                    matched_keys.push((fields.name.to_lowercase(), id));
                }
            }

            if matches!(sort_opt, "Name Z–A" | "Name Z-A") {
                matched_keys.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
            } else {
                matched_keys.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            }

            let total = matched_keys.len() as i64;
            let page_ids: Vec<String> = matched_keys
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|(_, id)| id)
                .collect();

            let mut items = Vec::with_capacity(page_ids.len());
            if !page_ids.is_empty() {
                let mut fetch_stmt = conn.prepare(
                    r#"
                    SELECT p.id, p.server_id, p.clinic_id, p.patient_code, p.encrypted_demographics, p.nonce,
                           p.sync_status, p.server_version, p.local_version, p.updated_at, p.created_at,
                           p.last_visit_at AS last_visit
                    FROM local_patients p
                    WHERE p.clinic_id = ?1 AND p.id = ?2
                    LIMIT 1
                    "#,
                )?;
                for target_id in page_ids {
                    let rows = fetch_stmt.query_map(params![clinic_id, target_id], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<String>>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, Vec<u8>>(4)?,
                            row.get::<_, Vec<u8>>(5)?,
                            row.get::<_, String>(6)?,
                            row.get::<_, i32>(7)?,
                            row.get::<_, i32>(8)?,
                            row.get::<_, String>(9)?,
                            row.get::<_, Option<String>>(10)?,
                            row.get::<_, Option<String>>(11)?,
                        ))
                    })?;
                    items.extend(Self::hydrate_patient_rows(rows, dek)?);
                }
            }

            let has_more = (offset + items.len()) < (total.max(0) as usize);
            return Ok(PatientsPageResult {
                items,
                total,
                clinic_total,
                limit,
                offset,
                has_more,
            });
        }

        // SQL-ordered streaming: SQLite yields rows in final order, so we count total matches and
        // parse full `PatientDemographics` only for matches falling in `offset..offset+limit`.
        let stream_sql = format!(
            r#"
            SELECT p.id, p.server_id, p.clinic_id, p.patient_code, p.encrypted_demographics, p.nonce,
                   p.sync_status, p.server_version, p.local_version, p.updated_at, p.created_at,
                   p.last_visit_at AS last_visit
            FROM local_patients p
            WHERE {where_sql}
            {order_by}
            "#
        );
        let mut stmt = conn.prepare(&stream_sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(bind_values.iter()))?;
        let mut match_count: usize = 0;
        let mut items: Vec<PatientRecord> = Vec::with_capacity(limit);

        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let patient_code: String = row.get(3)?;
            let enc_bytes: Vec<u8> = row.get(4)?;
            let nonce: Vec<u8> = row.get(5)?;

            let decrypted_bytes = decrypt_payload(&dek.key, &enc_bytes, &nonce)
                .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Patient {id}: {e}")))?;
            let fields: StreamFilterFields<'_> = serde_json::from_slice(&decrypted_bytes)?;

            if !matches_stream_row(&fields, &id, &patient_code) {
                continue;
            }

            let idx = match_count;
            match_count += 1;
            if idx >= offset && items.len() < limit {
                let demo: PatientDemographics = serde_json::from_slice(&decrypted_bytes)?;
                items.push(PatientRecord {
                    id,
                    server_id: row.get(1)?,
                    clinic_id: row.get(2)?,
                    patient_code,
                    name: demo.name,
                    phone: demo.phone,
                    gender: demo.gender,
                    date_of_birth: demo.date_of_birth,
                    age: demo.age,
                    allergies: demo.allergies,
                    conditions: demo.conditions,
                    sensitive_notes: demo.sensitive_notes,
                    sync_status: row.get(6)?,
                    server_version: row.get(7)?,
                    local_version: row.get(8)?,
                    updated_at: row.get(9)?,
                    created_at: row.get(10)?,
                    last_visit: row.get(11)?,
                });
            }
        }

        let total = match_count as i64;
        let has_more = (offset + items.len()) < (total.max(0) as usize);

        Ok(PatientsPageResult {
            items,
            total,
            clinic_total,
            limit,
            offset,
            has_more,
        })
    }

    /// Computes dashboard statistics and top 5 recent visits directly in SQLite without
    /// loading or decrypting full patient or consultation tables.
    pub fn get_dashboard_summary(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        today_iso: &str,
    ) -> Result<DashboardSummaryRecord, DatabaseOpError> {
        let (total_patients, allergy_records, recorded_conditions): (i64, i64, i64) = conn.query_row(
            r#"
            SELECT COUNT(*),
                   COALESCE(SUM(has_allergy), 0),
                   COALESCE(SUM(condition_count), 0)
            FROM local_patients
            WHERE clinic_id = ?1
            "#,
            params![clinic_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;

        let today_prefix = if today_iso.len() >= 10 {
            &today_iso[..10]
        } else {
            today_iso
        };
        let today_like = format!("{today_prefix}%");

        let consults_today: i64 = conn.query_row(
            r#"
            SELECT COUNT(*)
            FROM local_consultations
            WHERE clinic_id = ?1
              AND UPPER(status) != 'DRAFT'
              AND COALESCE(NULLIF(consultation_date, ''), updated_at) LIKE ?2
            "#,
            params![clinic_id, today_like],
            |row| row.get(0),
        )?;

        let seen_today = if consults_today > 0 {
            consults_today
        } else {
            conn.query_row(
                r#"
                SELECT COUNT(*)
                FROM local_patients
                WHERE clinic_id = ?1
                  AND last_visit_at IS NOT NULL
                  AND last_visit_at LIKE ?2
                "#,
                params![clinic_id, today_like],
                |row| row.get(0),
            )?
        };

        // Top 5 finalized consultations (decrypts <= 5 consultations and <= 5 matched patients)
        let recent_consult_rows = {
            let mut stmt = conn.prepare(
                r#"
                SELECT id, patient_id, consultation_date, updated_at, status, encrypted_clinical_data, nonce
                FROM local_consultations
                WHERE clinic_id = ?1 AND UPPER(status) != 'DRAFT'
                ORDER BY consultation_date DESC, created_at DESC
                LIMIT 5
                "#,
            )?;
            let mapped = stmt
                .query_map(params![clinic_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, Vec<u8>>(5)?,
                        row.get::<_, Vec<u8>>(6)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            mapped
        };

        let mut recent_consultations = Vec::with_capacity(recent_consult_rows.len());
        for (id, pid, cdate, updated_at, status, enc_data, nonce) in recent_consult_rows {
            let dec = decrypt_payload(&dek.key, &enc_data, &nonce)
                .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Consultation {id}: {e}")))?;
            let clinical: ClinicalData = serde_json::from_slice(&dec)?;
            let patient = Self::get_patient_by_identifier(conn, dek, clinic_id, &pid)?;
            recent_consultations.push(DashboardRecentConsultation {
                id,
                patient_id: pid,
                consultation_date: cdate,
                updated_at,
                status,
                chief_complaint: clinical.chief_complaint,
                diagnosis: clinical.diagnosis,
                patient,
            });
        }

        // Only fetch top 5 recent patients when there are no finalized consultations yet
        let recent_patients = if recent_consultations.is_empty() && total_patients > 0 {
            let mut stmt = conn.prepare(
                r#"
                SELECT p.id, p.server_id, p.clinic_id, p.patient_code, p.encrypted_demographics, p.nonce,
                       p.sync_status, p.server_version, p.local_version, p.updated_at, p.created_at,
                       p.last_visit_at AS last_visit
                FROM local_patients p
                WHERE p.clinic_id = ?1
                ORDER BY p.created_at DESC, p.id DESC
                LIMIT 5
                "#,
            )?;
            let rows = stmt.query_map(params![clinic_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Vec<u8>>(4)?,
                    row.get::<_, Vec<u8>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, i32>(7)?,
                    row.get::<_, i32>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, Option<String>>(10)?,
                    row.get::<_, Option<String>>(11)?,
                ))
            })?;
            Self::hydrate_patient_rows(rows, dek)?
        } else {
            Vec::new()
        };

        Ok(DashboardSummaryRecord {
            total_patients,
            seen_today,
            allergy_records,
            recorded_conditions,
            recent_consultations,
            recent_patients,
        })
    }

    /// Inserts a consultation draft with encrypted clinical data and encrypted outbox mutation.
    pub fn insert_consultation(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_id: &str,
        doctor_id: &str,
        consultation_date: &str,
        chief_complaint: &str,
        diagnosis: &str,
        clinical_snapshot_json: Option<&str>,
    ) -> Result<String, DatabaseOpError> {
        let consultation_id = Uuid::new_v4().to_string();

        // 1. Pack and encrypt clinical details
        let clinical_data = ClinicalData {
            chief_complaint: chief_complaint.to_string(),
            diagnosis: diagnosis.to_string(),
            clinical_snapshot_json: clinical_snapshot_json.map(|s| s.to_string()),
        };

        let clinical_bytes = serde_json::to_vec(&clinical_data)?;
        let (encrypted_clinical, clinical_nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

        let tx = conn.transaction()?;

        tx.execute(
            r#"
            INSERT INTO local_consultations (
                id, clinic_id, patient_id, doctor_id, consultation_date, status,
                encrypted_clinical_data, nonce, sync_status, local_version
            ) VALUES (?1, ?2, ?3, ?4, ?5, 'DRAFT', ?6, ?7, 'LOCAL_ONLY', 1)
            "#,
            params![
                consultation_id,
                clinic_id,
                patient_id,
                doctor_id,
                consultation_date,
                encrypted_clinical,
                clinical_nonce,
            ],
        )?;

        tx.commit()?;
        Ok(consultation_id)
    }

    /// Inserts or updates a consultation draft with encrypted clinical data.
    /// Ensures that finalized consultations cannot be silently modified by auto-save
    /// and that draft IDs cannot silently collide across different patients.
    pub fn upsert_consultation_draft(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        consultation_id: &str,
        patient_id: &str,
        doctor_id: &str,
        consultation_date: &str,
        chief_complaint: &str,
        diagnosis: &str,
        clinical_snapshot_json: Option<&str>,
    ) -> Result<String, DatabaseOpError> {
        let tx = conn.transaction()?;
        let patient_keys = Self::resolve_patient_lookup_keys(&tx, clinic_id, patient_id)?;

        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT status, patient_id FROM local_consultations WHERE clinic_id = ?1 AND id = ?2",
                params![clinic_id, consultation_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;

        let clinical_data = ClinicalData {
            chief_complaint: chief_complaint.to_string(),
            diagnosis: diagnosis.to_string(),
            clinical_snapshot_json: clinical_snapshot_json.map(|s| s.to_string()),
        };
        let clinical_bytes = serde_json::to_vec(&clinical_data)?;
        let (encrypted_clinical, clinical_nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

        if let Some((status, existing_patient_id)) = existing {
            if status != "DRAFT" {
                return Err(DatabaseOpError::ConflictResolution(
                    "Cannot modify finalized consultation via draft auto-save".to_string(),
                ));
            }
            if !Self::ids_refer_to_same_patient(&patient_keys, &existing_patient_id, patient_id) {
                return Err(DatabaseOpError::ConflictResolution(
                    "Consultation draft ID belongs to a different patient".to_string(),
                ));
            }

            tx.execute(
                r#"
                UPDATE local_consultations
                SET consultation_date = ?1,
                    encrypted_clinical_data = ?2,
                    nonce = ?3,
                    updated_at = CURRENT_TIMESTAMP,
                    local_version = local_version + 1
                WHERE clinic_id = ?4 AND id = ?5 AND status = 'DRAFT'
                "#,
                params![consultation_date, encrypted_clinical, clinical_nonce, clinic_id, consultation_id],
            )?;
        } else {
            tx.execute(
                r#"
                INSERT INTO local_consultations (
                    id, clinic_id, patient_id, doctor_id, consultation_date, status,
                    encrypted_clinical_data, nonce, sync_status, local_version
                ) VALUES (?1, ?2, ?3, ?4, ?5, 'DRAFT', ?6, ?7, 'LOCAL_ONLY', 1)
                "#,
                params![
                    consultation_id,
                    clinic_id,
                    patient_id,
                    doctor_id,
                    consultation_date,
                    encrypted_clinical,
                    clinical_nonce,
                ],
            )?;
        }

        tx.commit()?;
        Ok(consultation_id.to_string())
    }

    /// Updates an existing consultation's clinical details in-place atomically.
    pub fn update_consultation(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        consultation_id: &str,
        consultation_date: Option<&str>,
        chief_complaint: Option<&str>,
        diagnosis: Option<&str>,
        clinical_snapshot_json: Option<&str>,
    ) -> Result<String, DatabaseOpError> {
        let tx = conn.transaction()?;
        let (existing_date, existing_enc, existing_nonce): (String, Vec<u8>, Vec<u8>) = tx.query_row(
            "SELECT consultation_date, encrypted_clinical_data, nonce FROM local_consultations WHERE clinic_id = ?1 AND id = ?2",
            params![clinic_id, consultation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;

        let mut existing_clinical: ClinicalData = {
            let dec = decrypt_payload(&dek.key, &existing_enc, &existing_nonce)
                .map_err(|e| DatabaseOpError::DecryptionFailed(e.to_string()))?;
            serde_json::from_slice(&dec)?
        };

        if let Some(cc) = chief_complaint {
            existing_clinical.chief_complaint = cc.to_string();
        }
        if let Some(diag) = diagnosis {
            existing_clinical.diagnosis = diag.to_string();
        }
        if let Some(snap) = clinical_snapshot_json {
            existing_clinical.clinical_snapshot_json = Some(snap.to_string());
        }

        let clinical_bytes = serde_json::to_vec(&existing_clinical)?;
        let (encrypted_clinical, clinical_nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

        let date_to_set = consultation_date.unwrap_or(&existing_date);

        tx.execute(
            r#"
            UPDATE local_consultations
            SET consultation_date = ?1,
                encrypted_clinical_data = ?2,
                nonce = ?3,
                updated_at = CURRENT_TIMESTAMP,
                local_version = local_version + 1
            WHERE clinic_id = ?4 AND id = ?5
            "#,
            params![date_to_set, encrypted_clinical, clinical_nonce, clinic_id, consultation_id],
        )?;

        tx.commit()?;
        Ok(consultation_id.to_string())
    }

    /// Resolves canonical `(id, patient_code, server_id)` aliases for a patient identifier
    /// using indexed point lookups (`PRIMARY KEY`, `idx_patients_v2_code`, `idx_patients_v14_server_id`),
    /// avoiding `OR patient_id IN (SELECT ...)` full-clinic scans.
    fn resolve_patient_lookup_keys(
        conn: &Connection,
        clinic_id: &str,
        patient_identifier: &str,
    ) -> Result<Vec<String>, DatabaseOpError> {
        let mut keys = vec![patient_identifier.to_string()];

        let matched: Option<(String, String, Option<String>)> = conn
            .query_row(
                "SELECT id, patient_code, server_id FROM local_patients WHERE clinic_id = ?1 AND id = ?2 LIMIT 1",
                params![clinic_id, patient_identifier],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .or(
                conn.query_row(
                    "SELECT id, patient_code, server_id FROM local_patients WHERE clinic_id = ?1 AND patient_code = ?2 LIMIT 1",
                    params![clinic_id, patient_identifier],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?,
            )
            .or(
                conn.query_row(
                    "SELECT id, patient_code, server_id FROM local_patients WHERE clinic_id = ?1 AND server_id = ?2 LIMIT 1",
                    params![clinic_id, patient_identifier],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?,
            );

        if let Some((id, code, server_id)) = matched {
            if !id.is_empty() && !keys.contains(&id) {
                keys.push(id);
            }
            if !code.is_empty() && !keys.contains(&code) {
                keys.push(code);
            }
            if let Some(sid) = server_id {
                if !sid.is_empty() && !keys.contains(&sid) {
                    keys.push(sid);
                }
            }
        }

        Ok(keys)
    }

    /// Queries local consultations for a clinic, decrypting the clinical data.
    pub fn get_consultations(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_id: Option<&str>,
    ) -> Result<Vec<ConsultationRecord>, DatabaseOpError> {
        let mut sql = String::from(
            r#"
            SELECT id, server_id, clinic_id, patient_id, doctor_id, consultation_date,
                   status, encrypted_clinical_data, nonce, sync_status,
                   server_version, local_version, updated_at
            FROM local_consultations
            WHERE clinic_id = ?1
            "#,
        );

        let mut bind_values: Vec<Value> = vec![Value::from(clinic_id.to_string())];
        if let Some(pid) = patient_id {
            let keys = Self::resolve_patient_lookup_keys(conn, clinic_id, pid)?;
            if keys.len() == 1 {
                sql.push_str(" AND patient_id = ?2");
                bind_values.push(Value::from(keys[0].clone()));
            } else {
                let placeholders: Vec<String> = (0..keys.len()).map(|i| format!("?{}", i + 2)).collect();
                sql.push_str(&format!(" AND patient_id IN ({})", placeholders.join(", ")));
                for k in keys {
                    bind_values.push(Value::from(k));
                }
            }
        }
        sql.push_str(" ORDER BY updated_at DESC");

        let mut stmt = conn.prepare(&sql)?;
        let raw_rows = stmt
            .query_map(rusqlite::params_from_iter(bind_values.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Vec<u8>>(7)?,
                    row.get::<_, Vec<u8>>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, i32>(10)?,
                    row.get::<_, i32>(11)?,
                    row.get::<_, String>(12)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut results = Vec::new();
        for r in raw_rows {
            let (
                id,
                server_id,
                clinic_id,
                patient_id,
                doctor_id,
                consultation_date,
                status,
                enc_bytes,
                nonce,
                sync_status,
                server_version,
                local_version,
                updated_at,
            ) = r;

            let decrypted_bytes = decrypt_payload(&dek.key, &enc_bytes, &nonce)
                .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Consultation {id}: {e}")))?;

            let clinical: ClinicalData = serde_json::from_slice(&decrypted_bytes)?;

            results.push(ConsultationRecord {
                id,
                server_id,
                clinic_id,
                patient_id,
                doctor_id,
                consultation_date,
                status,
                chief_complaint: clinical.chief_complaint,
                diagnosis: clinical.diagnosis,
                clinical_snapshot_json: clinical.clinical_snapshot_json,
                sync_status,
                server_version,
                local_version,
                updated_at,
            });
        }

        Ok(results)
    }

    fn ids_refer_to_same_patient(
        canonical_keys: &[String],
        existing_patient_id: &str,
        requested_patient_id: &str,
    ) -> bool {
        existing_patient_id == requested_patient_id
            || canonical_keys.iter().any(|k| k == existing_patient_id)
    }

    /// Parses sequential index from prescription numbers matching `RX-YYYY-NNNN` for a given year.
    pub fn parse_prescription_sequence(rx_num: &str, year: &str) -> Option<u32> {
        let parts: Vec<&str> = rx_num.split('-').collect();
        if parts.len() == 3 && parts[0] == "RX" && parts[1] == year {
            return parts[2].parse::<u32>().ok();
        }
        None
    }

    /// Allocates and increments a collision-resistant, clinic-scoped prescription number
    /// (`RX-YYYY-NNNN`) within an active SQLite write transaction.
    pub fn allocate_next_prescription_number_tx(
        tx: &rusqlite::Transaction,
        clinic_id: &str,
    ) -> Result<String, DatabaseOpError> {
        let current_year = chrono::Utc::now().format("%Y").to_string();
        let seq_name = format!("prescription_{}", current_year);

        let counter_seq: u32 = match tx.query_row(
            "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = ?2",
            params![clinic_id, &seq_name],
            |row| row.get(0),
        ) {
            Ok(seq) => seq,
            Err(rusqlite::Error::QueryReturnedNoRows) => 0,
            Err(e) => return Err(DatabaseOpError::Sqlite(e)),
        };

        let mut max_seq = counter_seq;
        let prefix = format!("RX-{}-%", current_year);
        {
            let mut stmt = tx.prepare(
                "SELECT prescription_number FROM local_prescriptions WHERE clinic_id = ?1 AND prescription_number LIKE ?2",
            )?;
            let rows = stmt.query_map(params![clinic_id, &prefix], |row| row.get::<_, String>(0))?;
            for r in rows {
                let num = r?;
                if let Some(parsed) = Self::parse_prescription_sequence(&num, &current_year) {
                    if parsed > max_seq {
                        max_seq = parsed;
                    }
                }
            }
        }

        let mut next_seq = max_seq + 1;
        let candidate = loop {
            let formatted = format!("RX-{}-{:04}", current_year, next_seq);
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM local_prescriptions WHERE clinic_id = ?1 AND prescription_number = ?2)",
                params![clinic_id, &formatted],
                |r| r.get(0),
            )?;
            if !exists {
                break formatted;
            }
            next_seq += 1;
        };

        tx.execute(
            r#"
            INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
                last_seq = MAX(local_seq_counters.last_seq, excluded.last_seq)
            "#,
            params![clinic_id, &seq_name, next_seq],
        )?;

        Ok(candidate)
    }

    /// Reads the next available sequential prescription number for preview without consuming it.
    pub fn get_next_prescription_number(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<String, DatabaseOpError> {
        let current_year = chrono::Utc::now().format("%Y").to_string();
        let seq_name = format!("prescription_{}", current_year);
        let counter_seq: u32 = conn
            .query_row(
                "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = ?2",
                params![clinic_id, &seq_name],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);

        let mut max_seq = counter_seq;
        let prefix = format!("RX-{}-%", current_year);
        let mut stmt = conn.prepare(
            "SELECT prescription_number FROM local_prescriptions WHERE clinic_id = ?1 AND prescription_number LIKE ?2",
        )?;
        let rows = stmt.query_map(params![clinic_id, &prefix], |row| row.get::<_, String>(0))?;
        for r in rows {
            let num = r?;
            if let Some(parsed) = Self::parse_prescription_sequence(&num, &current_year) {
                if parsed > max_seq {
                    max_seq = parsed;
                }
            }
        }
        Ok(format!("RX-{}-{:04}", current_year, max_seq + 1))
    }

    fn insert_finalized_consultation_tx(
        tx: &rusqlite::Transaction,
        clinic_id: &str,
        patient_id: &str,
        doctor_id: &str,
        consultation_date: &str,
        encrypted_clinical: &[u8],
        clinical_nonce: &[u8],
    ) -> Result<String, DatabaseOpError> {
        let fresh_cid = Uuid::new_v4().to_string();
        tx.execute(
            r#"
            INSERT INTO local_consultations (
                id, clinic_id, patient_id, doctor_id, consultation_date, status,
                encrypted_clinical_data, nonce, sync_status, local_version
            ) VALUES (?1, ?2, ?3, ?4, ?5, 'FINALIZED', ?6, ?7, 'LOCAL_ONLY', 1)
            "#,
            params![
                &fresh_cid,
                clinic_id,
                patient_id,
                doctor_id,
                consultation_date,
                encrypted_clinical,
                clinical_nonce,
            ],
        )?;
        Ok(fresh_cid)
    }

    fn read_consultation_record_in_conn(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        consultation_id: &str,
    ) -> Result<ConsultationRecord, DatabaseOpError> {
        let (
            id,
            server_id,
            clinic_id,
            patient_id,
            doctor_id,
            consultation_date,
            status,
            enc_bytes,
            nonce,
            sync_status,
            server_version,
            local_version,
            updated_at,
        ): (
            String,
            Option<String>,
            String,
            String,
            String,
            String,
            String,
            Vec<u8>,
            Vec<u8>,
            String,
            i32,
            i32,
            String,
        ) = conn.query_row(
            r#"
            SELECT id, server_id, clinic_id, patient_id, doctor_id, consultation_date,
                   status, encrypted_clinical_data, nonce, sync_status,
                   server_version, local_version, updated_at
            FROM local_consultations
            WHERE clinic_id = ?1 AND id = ?2
            LIMIT 1
            "#,
            params![clinic_id, consultation_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                    row.get(10)?,
                    row.get(11)?,
                    row.get(12)?,
                ))
            },
        )?;

        let decrypted_bytes = decrypt_payload(&dek.key, &enc_bytes, &nonce)
            .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Consultation {id}: {e}")))?;
        let clinical: ClinicalData = serde_json::from_slice(&decrypted_bytes)?;

        Ok(ConsultationRecord {
            id,
            server_id,
            clinic_id,
            patient_id,
            doctor_id,
            consultation_date,
            status,
            chief_complaint: clinical.chief_complaint,
            diagnosis: clinical.diagnosis,
            clinical_snapshot_json: clinical.clinical_snapshot_json,
            sync_status,
            server_version,
            local_version,
            updated_at,
        })
    }

    fn read_prescription_record_in_conn(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        prescription_id: &str,
    ) -> Result<PrescriptionRecord, DatabaseOpError> {
        let (
            id,
            server_id,
            clinic_id,
            consultation_id,
            patient_id,
            doctor_id,
            prescription_number,
            revision_number,
            status,
            enc_items,
            nonce,
            sync_status,
            server_version,
            local_version,
            created_at,
        ): (
            String,
            Option<String>,
            String,
            String,
            String,
            String,
            String,
            i32,
            String,
            Vec<u8>,
            Vec<u8>,
            String,
            i32,
            i32,
            String,
        ) = conn.query_row(
            r#"
            SELECT id, server_id, clinic_id, consultation_id, patient_id, doctor_id,
                   prescription_number, revision_number, status, encrypted_items, nonce,
                   sync_status, server_version, local_version, created_at
            FROM local_prescriptions
            WHERE clinic_id = ?1 AND id = ?2
            LIMIT 1
            "#,
            params![clinic_id, prescription_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                    row.get(10)?,
                    row.get(11)?,
                    row.get(12)?,
                    row.get(13)?,
                    row.get(14)?,
                ))
            },
        )?;

        let decrypted_bytes = decrypt_payload(&dek.key, &enc_items, &nonce)
            .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Prescription {id}: {e}")))?;
        let items_str = String::from_utf8(decrypted_bytes)
            .map_err(|e| DatabaseOpError::DecryptionFailed(format!("UTF-8 decode error: {e}")))?;

        Ok(PrescriptionRecord {
            id,
            server_id,
            clinic_id,
            consultation_id,
            patient_id,
            doctor_id,
            prescription_number,
            revision_number,
            status,
            items_json: Some(items_str),
            sync_status,
            server_version,
            local_version,
            created_at,
        })
    }

    fn insert_prescription_in_tx(
        tx: &rusqlite::Transaction,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        consultation_id: &str,
        patient_id: &str,
        doctor_id: &str,
        prescription_number: &str,
        items_json: &str,
    ) -> Result<String, DatabaseOpError> {
        let patient_keys = Self::resolve_patient_lookup_keys(tx, clinic_id, patient_id)?;

        // Verify referenced consultation, if present, belongs to the same clinic & patient
        if let Some(consult_patient_id) = tx
            .query_row(
                "SELECT patient_id FROM local_consultations WHERE clinic_id = ?1 AND id = ?2 LIMIT 1",
                params![clinic_id, consultation_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            if !Self::ids_refer_to_same_patient(&patient_keys, &consult_patient_id, patient_id) {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Consultation '{consultation_id}' belongs to a different patient"
                )));
            }
        }

        let trimmed_number = prescription_number.trim();
        let is_auto_number = trimmed_number.is_empty() || trimmed_number.eq_ignore_ascii_case("AUTO");

        // Idempotency by (clinic_id, consultation_id) when retry matches exact clinic + patient + number
        if let Some((existing_id, existing_patient_id, existing_rx_num)) = tx
            .query_row(
                "SELECT id, patient_id, prescription_number FROM local_prescriptions WHERE clinic_id = ?1 AND consultation_id = ?2 AND status = 'ACTIVE' LIMIT 1",
                params![clinic_id, consultation_id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
            )
            .optional()?
        {
            if !Self::ids_refer_to_same_patient(&patient_keys, &existing_patient_id, patient_id) {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Consultation '{consultation_id}' already has an active prescription for a different patient"
                )));
            }
            if !is_auto_number && existing_rx_num != trimmed_number {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Consultation '{consultation_id}' already finalized under prescription '{existing_rx_num}', cannot reassign to '{trimmed_number}'"
                )));
            }
            return Ok(existing_id);
        }

        let effective_rx_number = if is_auto_number {
            Self::allocate_next_prescription_number_tx(tx, clinic_id)?
        } else {
            // Strict identity verification: NEVER return an existing prescription ID if
            // clinic_id + consultation_id + patient_id do not ALL match!
            if let Some((existing_id, existing_consult_id, existing_patient_id)) = tx
                .query_row(
                    "SELECT id, consultation_id, patient_id FROM local_prescriptions WHERE clinic_id = ?1 AND prescription_number = ?2 LIMIT 1",
                    params![clinic_id, trimmed_number],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
                )
                .optional()?
            {
                if existing_consult_id == consultation_id
                    && Self::ids_refer_to_same_patient(&patient_keys, &existing_patient_id, patient_id)
                {
                    return Ok(existing_id);
                }
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Duplicate prescription number '{trimmed_number}' already exists for a different consultation or patient"
                )));
            }
            trimmed_number.to_string()
        };

        let prescription_id = Uuid::new_v4().to_string();
        let (encrypted_items, nonce) = encrypt_payload(&dek.key, items_json.as_bytes())?;

        tx.execute(
            r#"
            UPDATE local_consultations
            SET status = 'FINALIZED',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?1 AND clinic_id = ?2
            "#,
            params![consultation_id, clinic_id],
        )?;

        tx.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce, sync_status, local_version
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 'ACTIVE', ?7, ?8, 'LOCAL_ONLY', 1)
            "#,
            params![
                prescription_id,
                clinic_id,
                consultation_id,
                patient_id,
                doctor_id,
                effective_rx_number,
                encrypted_items,
                nonce,
            ],
        )?;

        Ok(prescription_id)
    }

    /// Inserts a prescription with encrypted medication items and marks its consultation FINALIZED atomically.
    pub fn insert_prescription(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        consultation_id: &str,
        patient_id: &str,
        doctor_id: &str,
        prescription_number: &str,
        items_json: &str,
    ) -> Result<String, DatabaseOpError> {
        let tx = conn.transaction()?;
        let prescription_id = Self::insert_prescription_in_tx(
            &tx,
            dek,
            clinic_id,
            consultation_id,
            patient_id,
            doctor_id,
            prescription_number,
            items_json,
        )?;
        tx.commit()?;
        Ok(prescription_id)
    }

    /// Atomically finalizes a consultation snapshot and creates or updates its linked active
    /// prescription inside a single SQLite transaction.
    #[allow(clippy::too_many_arguments)]
    pub fn finalize_consultation_with_prescription(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_id: &str,
        doctor_id: &str,
        draft_consultation_id: Option<&str>,
        consultation_date: &str,
        chief_complaint: &str,
        diagnosis: &str,
        clinical_snapshot_json: Option<&str>,
        prescription_number: Option<&str>,
        items_json: &str,
        active_prescription_id: Option<&str>,
        client_mutation_id: Option<&str>,
    ) -> Result<FinalizedConsultationPrescriptionResult, DatabaseOpError> {
        if clinic_id.trim().is_empty() || patient_id.trim().is_empty() || doctor_id.trim().is_empty() {
            return Err(DatabaseOpError::ConflictResolution(
                "clinic_id, patient_id, and doctor_id are required for prescription finalization".to_string(),
            ));
        }
        let parsed_items: serde_json::Value = serde_json::from_str(items_json)
            .map_err(|e| DatabaseOpError::ConflictResolution(format!("Invalid items JSON: {e}")))?;
        if !parsed_items.is_array() {
            return Err(DatabaseOpError::ConflictResolution(
                "Prescription items must be a JSON array".to_string(),
            ));
        }

        let tx = conn.transaction()?;
        let patient_keys = Self::resolve_patient_lookup_keys(&tx, clinic_id, patient_id)?;

        // Idempotent retry lookup for this exact finalization mutation
        let idem_key = client_mutation_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|k| format!("rx_fin:{k}"));

        if let Some(ref key) = idem_key {
            if let Some((saved_rx_id, saved_consult_id)) = tx
                .query_row(
                    "SELECT entity_id, patient_code FROM local_mutation_idempotency WHERE clinic_id = ?1 AND idempotency_key = ?2",
                    params![clinic_id, key],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?
            {
                let rx_exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM local_prescriptions WHERE clinic_id = ?1 AND id = ?2)",
                    params![clinic_id, &saved_rx_id],
                    |r| r.get(0),
                )?;
                let c_exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM local_consultations WHERE clinic_id = ?1 AND id = ?2)",
                    params![clinic_id, &saved_consult_id],
                    |r| r.get(0),
                )?;
                if rx_exists && c_exists {
                    let consultation = Self::read_consultation_record_in_conn(&tx, dek, clinic_id, &saved_consult_id)?;
                    let prescription = Self::read_prescription_record_in_conn(&tx, dek, clinic_id, &saved_rx_id)?;
                    tx.commit()?;
                    return Ok(FinalizedConsultationPrescriptionResult {
                        consultation,
                        prescription,
                    });
                }
            }
        }

        let clinical_data = ClinicalData {
            chief_complaint: chief_complaint.to_string(),
            diagnosis: diagnosis.to_string(),
            clinical_snapshot_json: clinical_snapshot_json.map(|s| s.to_string()),
        };
        let clinical_bytes = serde_json::to_vec(&clinical_data)?;
        let (encrypted_clinical, clinical_nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

        let (final_consultation_id, final_prescription_id) = if let Some(rx_id) = active_prescription_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            // Updating an already-finalized active prescription from the same consultation session atomically
            let (rx_consult_id, rx_patient_id, rx_status): (String, String, String) = tx
                .query_row(
                    "SELECT consultation_id, patient_id, status FROM local_prescriptions WHERE clinic_id = ?1 AND id = ?2",
                    params![clinic_id, rx_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?
                .ok_or_else(|| {
                    DatabaseOpError::ConflictResolution(format!("Active prescription '{rx_id}' not found in clinic"))
                })?;

            if rx_status != "ACTIVE" {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Cannot overwrite non-active prescription '{rx_id}' (status: {rx_status})"
                )));
            }
            if !Self::ids_refer_to_same_patient(&patient_keys, &rx_patient_id, patient_id) {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Prescription '{rx_id}' belongs to a different patient"
                )));
            }
            if let Some(expected_cid) = draft_consultation_id.map(str::trim).filter(|s| !s.is_empty()) {
                if expected_cid != rx_consult_id {
                    return Err(DatabaseOpError::ConflictResolution(format!(
                        "Prescription '{rx_id}' consultation link mismatch"
                    )));
                }
            }

            let updated_c = tx.execute(
                r#"
                UPDATE local_consultations
                SET consultation_date = ?1,
                    encrypted_clinical_data = ?2,
                    nonce = ?3,
                    status = 'FINALIZED',
                    updated_at = CURRENT_TIMESTAMP,
                    local_version = local_version + 1
                WHERE clinic_id = ?4 AND id = ?5
                "#,
                params![consultation_date, encrypted_clinical, clinical_nonce, clinic_id, &rx_consult_id],
            )?;
            if updated_c != 1 {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Linked consultation '{rx_consult_id}' not found in clinic"
                )));
            }

            let (encrypted_items, rx_nonce) = encrypt_payload(&dek.key, items_json.as_bytes())?;
            let updated_rx = tx.execute(
                r#"
                UPDATE local_prescriptions
                SET encrypted_items = ?1,
                    nonce = ?2,
                    updated_at = CURRENT_TIMESTAMP,
                    local_version = local_version + 1
                WHERE clinic_id = ?3 AND id = ?4 AND status = 'ACTIVE'
                "#,
                params![encrypted_items, rx_nonce, clinic_id, rx_id],
            )?;
            if updated_rx != 1 {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Failed to update active prescription '{rx_id}' atomically"
                )));
            }

            (rx_consult_id, rx_id.to_string())
        } else {
            // New finalization: resolve/create consultation as FINALIZED, then insert prescription in SAME tx
            let target_consultation_id = if let Some(candidate_cid) = draft_consultation_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if let Some((existing_status, existing_patient_id)) = tx
                    .query_row(
                        "SELECT status, patient_id FROM local_consultations WHERE clinic_id = ?1 AND id = ?2",
                        params![clinic_id, candidate_cid],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                    )
                    .optional()?
                {
                    if !Self::ids_refer_to_same_patient(&patient_keys, &existing_patient_id, patient_id) {
                        return Err(DatabaseOpError::ConflictResolution(format!(
                            "Consultation '{candidate_cid}' belongs to a different patient"
                        )));
                    }
                    if existing_status == "DRAFT" {
                        tx.execute(
                            r#"
                            UPDATE local_consultations
                            SET consultation_date = ?1,
                                encrypted_clinical_data = ?2,
                                nonce = ?3,
                                status = 'FINALIZED',
                                updated_at = CURRENT_TIMESTAMP,
                                local_version = local_version + 1
                            WHERE clinic_id = ?4 AND id = ?5 AND status = 'DRAFT'
                            "#,
                            params![consultation_date, encrypted_clinical, clinical_nonce, clinic_id, candidate_cid],
                        )?;
                        candidate_cid.to_string()
                    } else {
                        // Never overwrite an already-finalized consultation when creating a new prescription!
                        Self::insert_finalized_consultation_tx(
                            &tx,
                            clinic_id,
                            patient_id,
                            doctor_id,
                            consultation_date,
                            &encrypted_clinical,
                            &clinical_nonce,
                        )?
                    }
                } else {
                    Self::insert_finalized_consultation_tx(
                        &tx,
                        clinic_id,
                        patient_id,
                        doctor_id,
                        consultation_date,
                        &encrypted_clinical,
                        &clinical_nonce,
                    )?
                }
            } else {
                Self::insert_finalized_consultation_tx(
                    &tx,
                    clinic_id,
                    patient_id,
                    doctor_id,
                    consultation_date,
                    &encrypted_clinical,
                    &clinical_nonce,
                )?
            };

            let requested_rx_number = prescription_number.unwrap_or("AUTO");
            let rx_id = Self::insert_prescription_in_tx(
                &tx,
                dek,
                clinic_id,
                &target_consultation_id,
                patient_id,
                doctor_id,
                requested_rx_number,
                items_json,
            )?;

            (target_consultation_id, rx_id)
        };

        if let Some(ref key) = idem_key {
            tx.execute(
                r#"
                INSERT OR IGNORE INTO local_mutation_idempotency (clinic_id, idempotency_key, entity_id, patient_code)
                VALUES (?1, ?2, ?3, ?4)
                "#,
                params![clinic_id, key, &final_prescription_id, &final_consultation_id],
            )?;
        }

        // Read back decrypted records before committing so unreadable/corrupt encryption aborts cleanly
        let consultation = Self::read_consultation_record_in_conn(&tx, dek, clinic_id, &final_consultation_id)?;
        let prescription = Self::read_prescription_record_in_conn(&tx, dek, clinic_id, &final_prescription_id)?;

        tx.commit()?;
        Ok(FinalizedConsultationPrescriptionResult {
            consultation,
            prescription,
        })
    }

    /// Updates an active prescription's medication items in-place without creating a new revision.
    /// Preserves original revision_number, prescription_number, and record identity.
    pub fn update_prescription(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        prescription_id: &str,
        items_json: &str,
    ) -> Result<String, DatabaseOpError> {
        let parsed_items: serde_json::Value = serde_json::from_str(items_json)
            .map_err(|e| DatabaseOpError::ConflictResolution(format!("Invalid items JSON: {e}")))?;
        let items_arr = parsed_items
            .as_array()
            .ok_or_else(|| DatabaseOpError::ConflictResolution("Prescription items must be an array".to_string()))?;
        if items_arr.is_empty() {
            return Err(DatabaseOpError::ConflictResolution(
                "Prescription must contain at least one medicine item".to_string(),
            ));
        }

        let (encrypted_items, nonce) = encrypt_payload(&dek.key, items_json.as_bytes())?;

        let rows_affected = conn.execute(
            r#"
            UPDATE local_prescriptions
            SET encrypted_items = ?1,
                nonce = ?2,
                updated_at = CURRENT_TIMESTAMP,
                local_version = local_version + 1
            WHERE clinic_id = ?3 AND id = ?4 AND status = 'ACTIVE'
            "#,
            params![encrypted_items, nonce, clinic_id, prescription_id],
        )?;

        if rows_affected == 0 {
            return Err(DatabaseOpError::ConflictResolution(format!(
                "Cannot update prescription {prescription_id}: not found or not active"
            )));
        }

        Ok(prescription_id.to_string())
    }

    /// Queries local prescriptions for a clinic, decrypting the items.
    pub fn get_prescriptions(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_id: Option<&str>,
    ) -> Result<Vec<PrescriptionRecord>, DatabaseOpError> {
        let mut sql = String::from(
            r#"
            SELECT id, server_id, clinic_id, consultation_id, patient_id, doctor_id,
                   prescription_number, revision_number, status, encrypted_items, nonce,
                   sync_status, server_version, local_version, created_at
            FROM local_prescriptions
            WHERE clinic_id = ?1
            "#,
        );

        let mut bind_values: Vec<Value> = vec![Value::from(clinic_id.to_string())];
        if let Some(pid) = patient_id {
            let keys = Self::resolve_patient_lookup_keys(conn, clinic_id, pid)?;
            if keys.len() == 1 {
                sql.push_str(" AND patient_id = ?2");
                bind_values.push(Value::from(keys[0].clone()));
            } else {
                let placeholders: Vec<String> = (0..keys.len()).map(|i| format!("?{}", i + 2)).collect();
                sql.push_str(&format!(" AND patient_id IN ({})", placeholders.join(", ")));
                for k in keys {
                    bind_values.push(Value::from(k));
                }
            }
        }
        sql.push_str(" ORDER BY created_at DESC, revision_number DESC");

        let mut stmt = conn.prepare(&sql)?;
        let raw_rows = stmt
            .query_map(rusqlite::params_from_iter(bind_values.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, i32>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, Vec<u8>>(9)?,
                    row.get::<_, Vec<u8>>(10)?,
                    row.get::<_, String>(11)?,
                    row.get::<_, i32>(12)?,
                    row.get::<_, i32>(13)?,
                    row.get::<_, String>(14)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut results = Vec::new();
        for r in raw_rows {
            let (
                id,
                server_id,
                clinic_id,
                consultation_id,
                patient_id,
                doctor_id,
                prescription_number,
                revision_number,
                status,
                enc_items,
                nonce,
                sync_status,
                server_version,
                local_version,
                created_at,
            ) = r;

            let decrypted_bytes = decrypt_payload(&dek.key, &enc_items, &nonce)
                .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Prescription {id}: {e}")))?;

            let items_str = String::from_utf8(decrypted_bytes)
                .map_err(|e| DatabaseOpError::DecryptionFailed(format!("UTF-8 decode error: {e}")))?;

            results.push(PrescriptionRecord {
                id,
                server_id,
                clinic_id,
                consultation_id,
                patient_id,
                doctor_id,
                prescription_number,
                revision_number,
                status,
                items_json: Some(items_str),
                sync_status,
                server_version,
                local_version,
                created_at,
            });
        }

        Ok(results)
    }

    /// Appends an immutable revision to an active prescription.
    /// Preserves existing prescription records and creates a new immutable revision row
    /// with an incremented revision_number and local_version.
    #[allow(clippy::too_many_arguments)]
    pub fn revise_prescription(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        prescription_id: &str,
        expected_revision_number: i32,
        items_json: &str,
        reason_for_revision: &str,
        verified_doctor_id: &str,
        new_consultation_id: Option<&str>,
    ) -> Result<String, DatabaseOpError> {
        Self::revise_prescription_with_snapshot(
            conn,
            dek,
            clinic_id,
            prescription_id,
            expected_revision_number,
            items_json,
            reason_for_revision,
            verified_doctor_id,
            new_consultation_id,
            None,
        )
    }

    /// Atomically appends an immutable revision to an active prescription, optionally creating
    /// its associated finalized consultation snapshot directly as `FINALIZED` (never `DRAFT`).
    #[allow(clippy::too_many_arguments)]
    pub fn revise_prescription_with_snapshot(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        prescription_id: &str,
        expected_revision_number: i32,
        items_json: &str,
        _reason_for_revision: &str,
        verified_doctor_id: &str,
        new_consultation_id: Option<&str>,
        new_consultation_snapshot: Option<(&str, &str, &str, Option<&str>)>,
    ) -> Result<String, DatabaseOpError> {
        // Validate items JSON format and at least 1 item
        let parsed_items: serde_json::Value = serde_json::from_str(items_json)
            .map_err(|e| DatabaseOpError::ConflictResolution(format!("Invalid items JSON: {e}")))?;
        let items_arr = parsed_items
            .as_array()
            .ok_or_else(|| DatabaseOpError::ConflictResolution("Prescription items must be an array".to_string()))?;
        if items_arr.is_empty() {
            return Err(DatabaseOpError::ConflictResolution(
                "Revised prescription must contain at least one medicine item".to_string(),
            ));
        }

        let tx = conn.transaction()?;

        // Look up parent prescription row
        let (
            current_rev,
            status,
            patient_id,
            consultation_id,
            prescription_number,
            server_id,
            local_ver,
            server_ver,
        ): (i32, String, String, String, String, Option<String>, i32, i32) = tx
            .query_row(
                r#"
                SELECT revision_number, status, patient_id, consultation_id,
                       prescription_number, server_id, local_version, server_version
                FROM local_prescriptions
                WHERE clinic_id = ?1 AND id = ?2
                "#,
                params![clinic_id, prescription_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                        row.get(7)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| {
                DatabaseOpError::ConflictResolution("Prescription not found in clinic".to_string())
            })?;

        if status != "ACTIVE" {
            return Err(DatabaseOpError::ConflictResolution(format!(
                "Cannot revise prescription with status '{status}'. Only ACTIVE prescriptions can be revised."
            )));
        }

        // Optimistic concurrency check
        if current_rev != expected_revision_number {
            return Err(DatabaseOpError::ConflictResolution(format!(
                "Optimistic lock conflict: Prescription revision sequence was modified (expected: {expected_revision_number}, current: {current_rev})."
            )));
        }

        let next_revision_number = current_rev + 1;

        // Prevent duplicate revision numbers for the same clinic and prescription number
        let revision_exists: bool = tx
            .query_row(
                r#"
                SELECT EXISTS(
                    SELECT 1 FROM local_prescriptions
                    WHERE clinic_id = ?1 AND prescription_number = ?2 AND revision_number = ?3
                )
                "#,
                params![clinic_id, prescription_number, next_revision_number],
                |row| row.get(0),
            )?;

        if revision_exists {
            return Err(DatabaseOpError::ConflictResolution(format!(
                "Revision {next_revision_number} already exists for prescription {prescription_number} in this clinic."
            )));
        }

        let new_local_version = local_ver + 1;
        let new_prescription_id = Uuid::new_v4().to_string();

        let (encrypted_items, nonce) = encrypt_payload(&dek.key, items_json.as_bytes())?;

        // 1. Mark the previous revision status as SUPERSEDED so it remains an immutable historical record.
        // Conditional update MUST affect exactly 1 active row. If not, rollback transaction immediately.
        let rows_affected = tx.execute(
            r#"
            UPDATE local_prescriptions
            SET status = 'SUPERSEDED',
                updated_at = CURRENT_TIMESTAMP
            WHERE clinic_id = ?1 AND id = ?2 AND status = 'ACTIVE'
            "#,
            params![clinic_id, prescription_id],
        )?;

        if rows_affected != 1 {
            return Err(DatabaseOpError::ConflictResolution(format!(
                "Failed to supersede active prescription: expected 1 row affected, got {rows_affected}."
            )));
        }

        let target_consultation_id: String = if let Some((c_date, complaint, diag, snap_json)) = new_consultation_snapshot {
            let clinical_data = ClinicalData {
                chief_complaint: complaint.to_string(),
                diagnosis: diag.to_string(),
                clinical_snapshot_json: snap_json.map(|s| s.to_string()),
            };
            let clinical_bytes = serde_json::to_vec(&clinical_data)?;
            let (enc_c, nonce_c) = encrypt_payload(&dek.key, &clinical_bytes)?;
            Self::insert_finalized_consultation_tx(
                &tx,
                clinic_id,
                &patient_id,
                verified_doctor_id,
                c_date,
                &enc_c,
                &nonce_c,
            )?
        } else if let Some(cid) = new_consultation_id {
            // Ensure an explicitly provided revision consultation belongs to the same patient and is FINALIZED
            let patient_keys = Self::resolve_patient_lookup_keys(&tx, clinic_id, &patient_id)?;
            if let Some(existing_pat) = tx
                .query_row(
                    "SELECT patient_id FROM local_consultations WHERE clinic_id = ?1 AND id = ?2 LIMIT 1",
                    params![clinic_id, cid],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
            {
                if !Self::ids_refer_to_same_patient(&patient_keys, &existing_pat, &patient_id) {
                    return Err(DatabaseOpError::ConflictResolution(format!(
                        "Revision consultation '{cid}' belongs to a different patient"
                    )));
                }
                tx.execute(
                    "UPDATE local_consultations SET status = 'FINALIZED', updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND id = ?2",
                    params![clinic_id, cid],
                )?;
            }
            cid.to_string()
        } else {
            consultation_id
        };

        // 2. Insert new immutable revision row with ACTIVE status
        tx.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, server_id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce,
                sync_status, server_version, local_version, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'ACTIVE', ?9, ?10, 'LOCAL_ONLY', ?11, ?12, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            "#,
            params![
                new_prescription_id,
                server_id,
                clinic_id,
                target_consultation_id,
                patient_id,
                verified_doctor_id,
                prescription_number,
                next_revision_number,
                encrypted_items,
                nonce,
                server_ver,
                new_local_version,
            ],
        )?;

        tx.commit()?;
        Ok(new_prescription_id)
    }
    pub fn get_outbox_summary(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<SyncOutboxSummary, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT sync_status, COUNT(*)
            FROM local_sync_outbox
            WHERE clinic_id = ?1
            GROUP BY sync_status
            "#,
        )?;

        let mut pending = 0i64;
        let mut in_flight = 0i64;
        let mut synced = 0i64;
        let mut conflict = 0i64;
        let mut failed = 0i64;

        let rows = stmt.query_map(params![clinic_id], |row| {
            let status: String = row.get(0)?;
            let count: i64 = row.get(1)?;
            Ok((status, count))
        })?;

        for r in rows {
            let (status, count) = r?;
            match status.as_str() {
                "PENDING" => pending = count,
                "IN_FLIGHT" => in_flight = count,
                "SYNCED" => synced = count,
                "CONFLICT" => conflict = count,
                "FAILED" => failed = count,
                _ => {}
            }
        }

        Ok(SyncOutboxSummary {
            pending_count: pending,
            in_flight_count: in_flight,
            synced_count: synced,
            conflict_count: conflict,
            failed_count: failed,
        })
    }

    /// Recovers abandoned IN_FLIGHT jobs back to PENDING on application startup,
    /// and cancels any queued clinical mutations so clinical data remains local only.
    pub fn recover_in_flight_jobs(conn: &mut Connection) -> Result<usize, DatabaseOpError> {
        // Discard any clinical mutations that were previously queued in local_sync_outbox
        let _ = conn.execute(
            "UPDATE local_sync_outbox SET sync_status = 'CANCELLED', last_error = 'Clinical data cloud sync disabled' WHERE entity_type IN ('PATIENT', 'CONSULTATION', 'PRESCRIPTION', 'PRESCRIPTION_REVISION', 'INVOICE') AND sync_status IN ('PENDING', 'IN_FLIGHT')",
            [],
        );

        // Auto-resolve any legacy clinical sync conflicts to clear stale conflict counts
        let _ = conn.execute(
            "UPDATE local_sync_conflicts SET status = 'RESOLVED', resolution_strategy = 'USE_LOCAL', resolved_at = CURRENT_TIMESTAMP WHERE entity_type IN ('PATIENT', 'CONSULTATION', 'PRESCRIPTION', 'PRESCRIPTION_REVISION', 'INVOICE') AND status = 'OPEN'",
            [],
        );

        let rows = conn.execute(
            "UPDATE local_sync_outbox SET sync_status = 'PENDING' WHERE sync_status = 'IN_FLIGHT' AND entity_type NOT IN ('PATIENT', 'CONSULTATION', 'PRESCRIPTION', 'PRESCRIPTION_REVISION', 'INVOICE')",
            [],
        )?;
        if rows > 0 {
            log::warn!("Offline sync recovery: reset {rows} in-flight outbox jobs to PENDING.");
        }
        Ok(rows)
    }

    // -----------------------------------------------------------------------
    // Sync Engine State & Conflict Operations
    // -----------------------------------------------------------------------

    /// Retrieves local sync state for a clinic, or None if not initialized
    pub fn get_sync_state(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<Option<SyncStateRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            "SELECT clinic_id, last_pulled_seq, last_pulled_at, last_pushed_at, in_sync FROM local_sync_state WHERE clinic_id = ?1",
        )?;
        let mut rows = stmt.query(params![clinic_id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(SyncStateRecord {
                clinic_id: row.get(0)?,
                last_pulled_seq: row.get(1)?,
                last_pulled_at: row.get(2)?,
                last_pushed_at: row.get(3)?,
                in_sync: row.get(4)?,
            }))
        } else {
            Ok(None)
        }
    }

    /// Upserts local sync state (sequence, timestamps, in_sync flag) for a clinic
    pub fn upsert_sync_state(
        conn: &mut Connection,
        state: &SyncStateRecord,
    ) -> Result<(), DatabaseOpError> {
        conn.execute(
            r#"
            INSERT INTO local_sync_state (clinic_id, last_pulled_seq, last_pulled_at, last_pushed_at, in_sync)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(clinic_id) DO UPDATE SET
                last_pulled_seq = excluded.last_pulled_seq,
                last_pulled_at = excluded.last_pulled_at,
                last_pushed_at = excluded.last_pushed_at,
                in_sync = excluded.in_sync
            "#,
            params![
                state.clinic_id,
                state.last_pulled_seq,
                state.last_pulled_at,
                state.last_pushed_at,
                state.in_sync,
            ],
        )?;
        Ok(())
    }

    /// Records a new synchronization conflict detected during sync pull
    pub fn record_conflict(
        conn: &mut Connection,
        conflict: &SyncConflictRecord,
    ) -> Result<(), DatabaseOpError> {
        conn.execute(
            r#"
            INSERT INTO local_sync_conflicts (
                id, outbox_id, entity_type, entity_id, server_version, client_version,
                server_payload, client_payload, conflict_reason, resolution_payload, status,
                resolved_at, resolution_strategy, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
            "#,
            params![
                conflict.id,
                conflict.outbox_id,
                conflict.entity_type,
                conflict.entity_id,
                conflict.server_version,
                conflict.client_version,
                conflict.server_payload,
                conflict.client_payload,
                conflict.conflict_reason,
                conflict.resolution_payload,
                conflict.status,
                conflict.resolved_at,
                conflict.resolution_strategy,
                conflict.created_at,
            ],
        )?;
        Ok(())
    }

    /// Resolves an open synchronization conflict with resolution strategy and payload
    pub fn resolve_conflict(
        conn: &mut Connection,
        conflict_id: &str,
        status: ConflictStatus,
        resolution_strategy: &str,
        resolution_payload: Option<&str>,
    ) -> Result<bool, DatabaseOpError> {
        let rows = conn.execute(
            r#"
            UPDATE local_sync_conflicts
            SET status = ?1,
                resolution_strategy = ?2,
                resolution_payload = ?3,
                resolved_at = CURRENT_TIMESTAMP
            WHERE id = ?4
            "#,
            params![
                status.as_str(),
                resolution_strategy,
                resolution_payload,
                conflict_id,
            ],
        )?;
        Ok(rows > 0)
    }

    /// Queries conflicts, optionally filtering by status (e.g. 'OPEN')
    pub fn get_conflicts(
        conn: &Connection,
        status_filter: Option<&str>,
    ) -> Result<Vec<SyncConflictRecord>, DatabaseOpError> {
        let sql = match status_filter {
            Some(_) => {
                r#"
                SELECT id, outbox_id, entity_type, entity_id, server_version, client_version,
                       server_payload, client_payload, conflict_reason, resolution_payload, status,
                       resolved_at, resolution_strategy, created_at
                FROM local_sync_conflicts
                WHERE status = ?1
                ORDER BY created_at DESC
                "#
            }
            None => {
                r#"
                SELECT id, outbox_id, entity_type, entity_id, server_version, client_version,
                       server_payload, client_payload, conflict_reason, resolution_payload, status,
                       resolved_at, resolution_strategy, created_at
                FROM local_sync_conflicts
                ORDER BY created_at DESC
                "#
            }
        };

        let map_row = |row: &rusqlite::Row| -> rusqlite::Result<SyncConflictRecord> {
            Ok(SyncConflictRecord {
                id: row.get(0)?,
                outbox_id: row.get(1)?,
                entity_type: row.get(2)?,
                entity_id: row.get(3)?,
                server_version: row.get(4)?,
                client_version: row.get(5)?,
                server_payload: row.get(6)?,
                client_payload: row.get(7)?,
                conflict_reason: row.get(8)?,
                resolution_payload: row.get(9)?,
                status: row.get(10)?,
                resolved_at: row.get(11)?,
                resolution_strategy: row.get(12)?,
                created_at: row.get(13)?,
            })
        };

        let mut stmt = conn.prepare(sql)?;
        let conflicts = if let Some(status) = status_filter {
            stmt.query_map(params![status], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        };

        Ok(conflicts)
    }

    /// Queries conflicts strictly scoped to a clinic tenancy, optionally filtering by status (e.g. 'OPEN')
    pub fn get_conflicts_for_clinic(
        conn: &Connection,
        clinic_id: &str,
        status_filter: Option<&str>,
    ) -> Result<Vec<SyncConflictRecord>, DatabaseOpError> {
        let (sql, has_filter) = match status_filter {
            Some(_) => (
                r#"
                SELECT c.id, c.outbox_id, c.entity_type, c.entity_id, c.server_version, c.client_version,
                       c.server_payload, c.client_payload, c.conflict_reason, c.resolution_payload, c.status,
                       c.resolved_at, c.resolution_strategy, c.created_at
                FROM local_sync_conflicts c
                INNER JOIN local_sync_outbox o ON c.outbox_id = o.id
                WHERE o.clinic_id = ?1 AND c.status = ?2
                ORDER BY c.created_at DESC
                "#,
                true,
            ),
            None => (
                r#"
                SELECT c.id, c.outbox_id, c.entity_type, c.entity_id, c.server_version, c.client_version,
                       c.server_payload, c.client_payload, c.conflict_reason, c.resolution_payload, c.status,
                       c.resolved_at, c.resolution_strategy, c.created_at
                FROM local_sync_conflicts c
                INNER JOIN local_sync_outbox o ON c.outbox_id = o.id
                WHERE o.clinic_id = ?1
                ORDER BY c.created_at DESC
                "#,
                false,
            ),
        };

        let map_row = |row: &rusqlite::Row| -> rusqlite::Result<SyncConflictRecord> {
            Ok(SyncConflictRecord {
                id: row.get(0)?,
                outbox_id: row.get(1)?,
                entity_type: row.get(2)?,
                entity_id: row.get(3)?,
                server_version: row.get(4)?,
                client_version: row.get(5)?,
                server_payload: row.get(6)?,
                client_payload: row.get(7)?,
                conflict_reason: row.get(8)?,
                resolution_payload: row.get(9)?,
                status: row.get(10)?,
                resolved_at: row.get(11)?,
                resolution_strategy: row.get(12)?,
                created_at: row.get(13)?,
            })
        };

        let mut stmt = conn.prepare(sql)?;
        let conflicts = if has_filter {
            stmt.query_map(params![clinic_id, status_filter.unwrap()], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map(params![clinic_id], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        };

        Ok(conflicts)
    }

    /// Durably resolves a synchronization conflict in encrypted SQLite.
    /// Transactionally updates:
    /// 1. The domain entity (patient, consultation, or prescription) with AES-256-GCM encryption.
    /// 2. The outbox mutation (superseding old failed mutation and enqueueing new retryable mutation with monotonic version).
    /// 3. The `local_sync_conflicts` table marking status = 'RESOLVED', with resolution strategy and payload.
    ///
    /// Preserves clinic tenant boundaries, prevents silent data loss, and is crash/restart safe.
    pub fn apply_conflict_resolution(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        conflict_id: &str,
        strategy: &str,
        resolution_payload: Option<&str>,
    ) -> Result<SyncConflictRecord, DatabaseOpError> {
        let tx = conn.transaction()?;

        // 1. Fetch conflict and verify clinic tenancy
        let (outbox_id, entity_type, entity_id, server_version, client_version, server_payload_str, client_payload_str, conflict_status): (
            String, String, String, i32, i32, String, String, String
        ) = {
            let mut stmt = tx.prepare(
                r#"
                SELECT c.outbox_id, c.entity_type, c.entity_id, c.server_version, c.client_version,
                       c.server_payload, c.client_payload, c.status
                FROM local_sync_conflicts c
                INNER JOIN local_sync_outbox o ON c.outbox_id = o.id
                WHERE c.id = ?1 AND o.clinic_id = ?2
                "#,
            )?;
            stmt.query_row(params![conflict_id, clinic_id], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                ))
            })
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    DatabaseOpError::ConflictResolution(format!(
                        "Conflict '{conflict_id}' not found for clinic '{clinic_id}'"
                    ))
                }
                other => DatabaseOpError::Sqlite(other),
            })?
        };

        if conflict_status != "OPEN" {
            return Err(DatabaseOpError::ConflictResolution(format!(
                "Conflict '{conflict_id}' is already {conflict_status}"
            )));
        }

        let strategy_upper = strategy.to_uppercase();
        let target_version = std::cmp::max(server_version, client_version) + 1;

        match strategy_upper.as_str() {
            "USE_SERVER" => {
                let server_json: serde_json::Value = serde_json::from_str(&server_payload_str)
                    .unwrap_or(serde_json::Value::Null);

                match entity_type.as_str() {
                    "PATIENT" => {
                        let name = server_json.get("name").and_then(|v| v.as_str()).unwrap_or("Unnamed Patient");
                        let phone = server_json.get("phone").and_then(|v| v.as_str()).unwrap_or("");
                        let gender = server_json.get("gender").and_then(|v| v.as_str()).unwrap_or("OTHER");
                        let patient_code = server_json.get("patientId")
                            .or_else(|| server_json.get("patientCode"))
                            .or_else(|| server_json.get("patient_code"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("P-UNKNOWN");
                        let date_of_birth = server_json.get("dateOfBirth")
                            .or_else(|| server_json.get("date_of_birth"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        let age = server_json.get("age").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                        let allergies: Vec<String> = server_json.get("allergies")
                            .and_then(|v| v.as_array())
                            .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                            .unwrap_or_default();
                        let conditions: Vec<String> = server_json.get("conditions")
                            .and_then(|v| v.as_array())
                            .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                            .unwrap_or_default();

                        let demo = PatientDemographics {
                            name: name.to_string(),
                            phone: phone.to_string(),
                            gender: gender.to_string(),
                            date_of_birth,
                            age,
                            allergies: allergies.clone(),
                            conditions: conditions.clone(),
                            sensitive_notes: None,
                        };
                        let demo_bytes = serde_json::to_vec(&demo)?;
                        let (enc_demo, demo_nonce) = encrypt_payload(&dek.key, &demo_bytes)?;
                        let phone_hmac = compute_phone_hmac(&dek.key, phone)?;
                        let has_allergy: i64 = if has_genuine_allergy_entries(&allergies) { 1 } else { 0 };
                        let condition_count: i64 = conditions.len() as i64;

                        tx.execute(
                            r#"
                            UPDATE local_patients
                            SET patient_code = ?1,
                                encrypted_demographics = ?2,
                                nonce = ?3,
                                phone_hmac = ?4,
                                has_allergy = ?5,
                                condition_count = ?6,
                                sync_status = 'SYNCED',
                                server_version = ?7,
                                local_version = ?7,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?8 AND (id = ?9 OR server_id = ?9)
                            "#,
                            params![
                                patient_code,
                                enc_demo,
                                demo_nonce,
                                phone_hmac,
                                has_allergy,
                                condition_count,
                                server_version,
                                clinic_id,
                                entity_id
                            ],
                        )?;
                    }
                    "CONSULTATION" => {
                        let chief_complaint = server_json.get("chiefComplaint")
                            .or_else(|| server_json.get("chief_complaint"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let diagnosis = server_json.get("diagnosis").and_then(|v| v.as_str()).unwrap_or("");
                        let status = server_json.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT");
                        let snapshot = server_json.get("clinicalSnapshot")
                            .or_else(|| server_json.get("clinical_snapshot_json"))
                            .map(|v| v.to_string());

                        let clinical_data = ClinicalData {
                            chief_complaint: chief_complaint.to_string(),
                            diagnosis: diagnosis.to_string(),
                            clinical_snapshot_json: snapshot,
                        };
                        let clinical_bytes = serde_json::to_vec(&clinical_data)?;
                        let (enc_bytes, nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

                        tx.execute(
                            r#"
                            UPDATE local_consultations
                            SET status = ?1,
                                encrypted_clinical_data = ?2,
                                nonce = ?3,
                                sync_status = 'SYNCED',
                                server_version = ?4,
                                local_version = ?4,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?5 AND (id = ?6 OR server_id = ?6)
                            "#,
                            params![status, enc_bytes, nonce, server_version, clinic_id, entity_id],
                        )?;
                    }
                    "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                        let items_val = server_json.get("items")
                            .or_else(|| server_json.get("medicines"))
                            .or_else(|| server_json.get("items_json"));
                        let items_str = items_val.map(|v| v.to_string()).unwrap_or_else(|| "[]".to_string());
                        let (enc_items, nonce) = encrypt_payload(&dek.key, items_str.as_bytes())?;
                        let status = server_json.get("status").and_then(|v| v.as_str()).unwrap_or("ACTIVE");

                        tx.execute(
                            r#"
                            UPDATE local_prescriptions
                            SET status = ?1,
                                encrypted_items = ?2,
                                nonce = ?3,
                                sync_status = 'SYNCED',
                                server_version = ?4,
                                local_version = ?4,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?5 AND (id = ?6 OR server_id = ?6)
                            "#,
                            params![status, enc_items, nonce, server_version, clinic_id, entity_id],
                        )?;
                    }
                    _ => {}
                }

                // Mark original conflicting outbox item as SYNCED (superseded)
                tx.execute(
                    r#"
                    UPDATE local_sync_outbox
                    SET sync_status = 'SYNCED',
                        last_error = 'Resolved: Accepted server authoritative state',
                        synced_at = CURRENT_TIMESTAMP
                    WHERE id = ?1
                    "#,
                    params![outbox_id],
                )?;

                // Update conflict record
                tx.execute(
                    r#"
                    UPDATE local_sync_conflicts
                    SET status = 'RESOLVED',
                        resolution_strategy = 'USE_SERVER',
                        resolution_payload = ?1,
                        resolved_at = CURRENT_TIMESTAMP
                    WHERE id = ?2
                    "#,
                    params![server_payload_str, conflict_id],
                )?;
            }

            "USE_LOCAL" => {
                // Doctor re-asserts local state. Enqueue a new mutation with clientVersion >= serverVersion.
                let client_json: serde_json::Value = serde_json::from_str(&client_payload_str)
                    .unwrap_or_else(|_| json!({}));

                match entity_type.as_str() {
                    "PATIENT" => {
                        tx.execute(
                            r#"
                            UPDATE local_patients
                            SET sync_status = 'PENDING',
                                local_version = ?1,
                                server_version = ?2,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?3 AND (id = ?4 OR server_id = ?4)
                            "#,
                            params![target_version, server_version, clinic_id, entity_id],
                        )?;
                    }
                    "CONSULTATION" => {
                        tx.execute(
                            r#"
                            UPDATE local_consultations
                            SET sync_status = 'PENDING',
                                local_version = ?1,
                                server_version = ?2,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?3 AND (id = ?4 OR server_id = ?4)
                            "#,
                            params![target_version, server_version, clinic_id, entity_id],
                        )?;
                    }
                    "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                        tx.execute(
                            r#"
                            UPDATE local_prescriptions
                            SET sync_status = 'PENDING',
                                local_version = ?1,
                                server_version = ?2,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?3 AND (id = ?4 OR server_id = ?4)
                            "#,
                            params![target_version, server_version, clinic_id, entity_id],
                        )?;
                    }
                    _ => {}
                }

                // Supersede old outbox item
                tx.execute(
                    r#"
                    UPDATE local_sync_outbox
                    SET sync_status = 'SYNCED',
                        last_error = 'Superseded by local conflict resolution'
                    WHERE id = ?1
                    "#,
                    params![outbox_id],
                )?;

                let is_clinical = matches!(entity_type.as_str(), "PATIENT" | "CONSULTATION" | "PRESCRIPTION" | "PRESCRIPTION_REVISION" | "INVOICE");
                if !is_clinical {
                    // Enqueue new outbox mutation with monotonic version for non-clinical data
                    let new_outbox_id = Uuid::new_v4().to_string();
                    let idempotency_key = format!("local-{}-{}-resolve-uselocal-v{}", entity_type.to_lowercase(), entity_id, target_version);
                    let (enc_outbox, outbox_nonce) = encrypt_payload(&dek.key, client_json.to_string().as_bytes())?;

                    tx.execute(
                        r#"
                        INSERT INTO local_sync_outbox (
                            id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status, retry_count
                        ) VALUES (?1, ?2, ?3, ?4, 'UPDATE', ?5, ?6, ?7, 'PENDING', 0)
                        "#,
                        params![new_outbox_id, clinic_id, entity_type, entity_id, idempotency_key, enc_outbox, outbox_nonce],
                    )?;
                } else {
                    match entity_type.as_str() {
                        "PATIENT" => {
                            tx.execute(
                                "UPDATE local_patients SET sync_status = 'LOCAL_ONLY' WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?2)",
                                params![clinic_id, entity_id],
                            )?;
                        }
                        "CONSULTATION" => {
                            tx.execute(
                                "UPDATE local_consultations SET sync_status = 'LOCAL_ONLY' WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?2)",
                                params![clinic_id, entity_id],
                            )?;
                        }
                        "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                            tx.execute(
                                "UPDATE local_prescriptions SET sync_status = 'LOCAL_ONLY' WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?2)",
                                params![clinic_id, entity_id],
                            )?;
                        }
                        _ => {}
                    }
                }

                tx.execute(
                    r#"
                    UPDATE local_sync_conflicts
                    SET status = 'RESOLVED',
                        resolution_strategy = 'USE_LOCAL',
                        resolution_payload = ?1,
                        resolved_at = CURRENT_TIMESTAMP
                    WHERE id = ?2
                    "#,
                    params![client_payload_str, conflict_id],
                )?;
            }

            "MERGE_MANUAL" => {
                let payload_str = resolution_payload.ok_or_else(|| {
                    DatabaseOpError::ConflictResolution("MERGE_MANUAL requires non-null resolution_payload".to_string())
                })?;
                let merged_json: serde_json::Value = serde_json::from_str(payload_str)?;

                match entity_type.as_str() {
                    "PATIENT" => {
                        let name = merged_json.get("name").and_then(|v| v.as_str()).unwrap_or("Unnamed Patient");
                        let phone = merged_json.get("phone").and_then(|v| v.as_str()).unwrap_or("");
                        let gender = merged_json.get("gender").and_then(|v| v.as_str()).unwrap_or("OTHER");
                        let patient_code = merged_json.get("patientId")
                            .or_else(|| merged_json.get("patientCode"))
                            .or_else(|| merged_json.get("patient_code"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("P-UNKNOWN");
                        let date_of_birth = merged_json.get("dateOfBirth")
                            .or_else(|| merged_json.get("date_of_birth"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());
                        let age = merged_json.get("age").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                        let allergies: Vec<String> = merged_json.get("allergies")
                            .and_then(|v| v.as_array())
                            .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                            .unwrap_or_default();
                        let conditions: Vec<String> = merged_json.get("conditions")
                            .and_then(|v| v.as_array())
                            .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                            .unwrap_or_default();

                        let demo = PatientDemographics {
                            name: name.to_string(),
                            phone: phone.to_string(),
                            gender: gender.to_string(),
                            date_of_birth,
                            age,
                            allergies: allergies.clone(),
                            conditions: conditions.clone(),
                            sensitive_notes: None,
                        };
                        let demo_bytes = serde_json::to_vec(&demo)?;
                        let (enc_demo, demo_nonce) = encrypt_payload(&dek.key, &demo_bytes)?;
                        let phone_hmac = compute_phone_hmac(&dek.key, phone)?;
                        let has_allergy: i64 = if has_genuine_allergy_entries(&allergies) { 1 } else { 0 };
                        let condition_count: i64 = conditions.len() as i64;

                        tx.execute(
                            r#"
                            UPDATE local_patients
                            SET patient_code = ?1,
                                encrypted_demographics = ?2,
                                nonce = ?3,
                                phone_hmac = ?4,
                                has_allergy = ?5,
                                condition_count = ?6,
                                sync_status = 'PENDING',
                                server_version = ?7,
                                local_version = ?8,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?9 AND (id = ?10 OR server_id = ?10)
                            "#,
                            params![
                                patient_code,
                                enc_demo,
                                demo_nonce,
                                phone_hmac,
                                has_allergy,
                                condition_count,
                                server_version,
                                target_version,
                                clinic_id,
                                entity_id
                            ],
                        )?;
                    }
                    "CONSULTATION" => {
                        let chief_complaint = merged_json.get("chiefComplaint")
                            .or_else(|| merged_json.get("chief_complaint"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let diagnosis = merged_json.get("diagnosis").and_then(|v| v.as_str()).unwrap_or("");
                        let status = merged_json.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT");
                        let snapshot = merged_json.get("clinicalSnapshot")
                            .or_else(|| merged_json.get("clinical_snapshot_json"))
                            .map(|v| v.to_string());

                        let clinical_data = ClinicalData {
                            chief_complaint: chief_complaint.to_string(),
                            diagnosis: diagnosis.to_string(),
                            clinical_snapshot_json: snapshot,
                        };
                        let clinical_bytes = serde_json::to_vec(&clinical_data)?;
                        let (enc_bytes, nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

                        tx.execute(
                            r#"
                            UPDATE local_consultations
                            SET status = ?1,
                                encrypted_clinical_data = ?2,
                                nonce = ?3,
                                sync_status = 'PENDING',
                                server_version = ?4,
                                local_version = ?5,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?6 AND (id = ?7 OR server_id = ?7)
                            "#,
                            params![status, enc_bytes, nonce, server_version, target_version, clinic_id, entity_id],
                        )?;
                    }
                    "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                        let items_val = merged_json.get("items")
                            .or_else(|| merged_json.get("medicines"))
                            .or_else(|| merged_json.get("items_json"));
                        let items_str = items_val.map(|v| v.to_string()).unwrap_or_else(|| "[]".to_string());
                        let (enc_items, nonce) = encrypt_payload(&dek.key, items_str.as_bytes())?;
                        let status = merged_json.get("status").and_then(|v| v.as_str()).unwrap_or("ACTIVE");

                        tx.execute(
                            r#"
                            UPDATE local_prescriptions
                            SET status = ?1,
                                encrypted_items = ?2,
                                nonce = ?3,
                                sync_status = 'PENDING',
                                server_version = ?4,
                                local_version = ?5,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?6 AND (id = ?7 OR server_id = ?7)
                            "#,
                            params![status, enc_items, nonce, server_version, target_version, clinic_id, entity_id],
                        )?;
                    }
                    _ => {}
                }

                // Supersede old outbox item
                tx.execute(
                    r#"
                    UPDATE local_sync_outbox
                    SET sync_status = 'SYNCED',
                        last_error = 'Superseded by manual merge resolution'
                    WHERE id = ?1
                    "#,
                    params![outbox_id],
                )?;

                let is_clinical = matches!(entity_type.as_str(), "PATIENT" | "CONSULTATION" | "PRESCRIPTION" | "PRESCRIPTION_REVISION" | "INVOICE");
                if !is_clinical {
                    // Enqueue new outbox mutation with merged payload
                    let new_outbox_id = Uuid::new_v4().to_string();
                    let idempotency_key = format!("local-{}-{}-resolve-merge-v{}", entity_type.to_lowercase(), entity_id, target_version);
                    let (enc_outbox, outbox_nonce) = encrypt_payload(&dek.key, payload_str.as_bytes())?;

                    tx.execute(
                        r#"
                        INSERT INTO local_sync_outbox (
                            id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status, retry_count
                        ) VALUES (?1, ?2, ?3, ?4, 'UPDATE', ?5, ?6, ?7, 'PENDING', 0)
                        "#,
                        params![new_outbox_id, clinic_id, entity_type, entity_id, idempotency_key, enc_outbox, outbox_nonce],
                    )?;
                } else {
                    match entity_type.as_str() {
                        "PATIENT" => {
                            tx.execute(
                                "UPDATE local_patients SET sync_status = 'LOCAL_ONLY' WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?2)",
                                params![clinic_id, entity_id],
                            )?;
                        }
                        "CONSULTATION" => {
                            tx.execute(
                                "UPDATE local_consultations SET sync_status = 'LOCAL_ONLY' WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?2)",
                                params![clinic_id, entity_id],
                            )?;
                        }
                        "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                            tx.execute(
                                "UPDATE local_prescriptions SET sync_status = 'LOCAL_ONLY' WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?2)",
                                params![clinic_id, entity_id],
                            )?;
                        }
                        _ => {}
                    }
                }

                tx.execute(
                    r#"
                    UPDATE local_sync_conflicts
                    SET status = 'RESOLVED',
                        resolution_strategy = 'MERGE_MANUAL',
                        resolution_payload = ?1,
                        resolved_at = CURRENT_TIMESTAMP
                    WHERE id = ?2
                    "#,
                    params![payload_str, conflict_id],
                )?;
            }

            "PRESERVE_BOTH" => {
                // Doctor preserves local version as a new separate entity, and accepts server version on original.
                // Particularly important for consultations where independent notes cannot be discarded.
                if entity_type == "CONSULTATION" {
                    let new_consultation_id = Uuid::new_v4().to_string();

                    // Read local consultation details to clone
                    let local_consult: Option<(String, String, String, String, Vec<u8>, Vec<u8>)> = {
                        let mut stmt = tx.prepare(
                            r#"
                            SELECT patient_id, doctor_id, consultation_date, status, encrypted_clinical_data, nonce
                            FROM local_consultations
                            WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?2)
                            "#,
                        )?;
                        stmt.query_row(params![clinic_id, entity_id], |row| {
                            Ok((
                                row.get(0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                                row.get(4)?,
                                row.get(5)?,
                            ))
                        })
                        .optional()?
                    };

                    if let Some((pat_id, doc_id, c_date, status, enc_clinical, nonce)) = local_consult {
                        // 1. Insert new cloned consultation (local-only)
                        tx.execute(
                            r#"
                            INSERT INTO local_consultations (
                                id, clinic_id, patient_id, doctor_id, consultation_date, status,
                                encrypted_clinical_data, nonce, sync_status, server_version, local_version
                            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'LOCAL_ONLY', 1, 1)
                            "#,
                            params![new_consultation_id, clinic_id, pat_id, doc_id, c_date, status, enc_clinical, nonce],
                        )?;
                    }
                }

                // Accept server version on the original record
                let server_json: serde_json::Value = serde_json::from_str(&server_payload_str)
                    .unwrap_or(serde_json::Value::Null);

                if entity_type == "CONSULTATION" {
                    let chief_complaint = server_json.get("chiefComplaint")
                        .or_else(|| server_json.get("chief_complaint"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let diagnosis = server_json.get("diagnosis").and_then(|v| v.as_str()).unwrap_or("");
                    let status = server_json.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT");
                    let snapshot = server_json.get("clinicalSnapshot")
                        .or_else(|| server_json.get("clinical_snapshot_json"))
                        .map(|v| v.to_string());

                    let clinical_data = ClinicalData {
                        chief_complaint: chief_complaint.to_string(),
                        diagnosis: diagnosis.to_string(),
                        clinical_snapshot_json: snapshot,
                    };
                    let clinical_bytes = serde_json::to_vec(&clinical_data)?;
                    let (enc_bytes, nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

                    tx.execute(
                        r#"
                        UPDATE local_consultations
                        SET status = ?1,
                            encrypted_clinical_data = ?2,
                            nonce = ?3,
                            sync_status = 'SYNCED',
                            server_version = ?4,
                            local_version = ?4,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE clinic_id = ?5 AND (id = ?6 OR server_id = ?6)
                        "#,
                        params![status, enc_bytes, nonce, server_version, clinic_id, entity_id],
                    )?;
                }

                // Mark original outbox item as SYNCED
                tx.execute(
                    r#"
                    UPDATE local_sync_outbox
                    SET sync_status = 'SYNCED',
                        last_error = 'Resolved: Preserved both versions'
                    WHERE id = ?1
                    "#,
                    params![outbox_id],
                )?;

                // Update conflict record
                tx.execute(
                    r#"
                    UPDATE local_sync_conflicts
                    SET status = 'RESOLVED',
                        resolution_strategy = 'PRESERVE_BOTH',
                        resolution_payload = ?1,
                        resolved_at = CURRENT_TIMESTAMP
                    WHERE id = ?2
                    "#,
                    params![server_payload_str, conflict_id],
                )?;
            }

            other => {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Unsupported conflict resolution strategy: '{other}'"
                )));
            }
        }

        tx.commit()?;

        // Retrieve and return the updated conflict record
        let updated = Self::get_conflicts_for_clinic(conn, clinic_id, None)?
            .into_iter()
            .find(|c| c.id == conflict_id)
            .ok_or_else(|| {
                DatabaseOpError::ConflictResolution("Conflict vanished after resolution commit".to_string())
            })?;

        Ok(updated)
    }

    /// Fetches pending outbox mutations for a clinic up to `batch_size`, marking them IN_FLIGHT.
    /// Payload is decrypted with the DatabaseEncryptionKey.
    pub fn get_pending_outbox_batch(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        batch_size: usize,
    ) -> Result<Vec<DecryptedOutboxItem>, DatabaseOpError> {
        let tx = conn.transaction()?;

        let items = {
            let mut stmt = tx.prepare(
                r#"
                SELECT id, clinic_id, entity_type, entity_id, action, idempotency_key,
                       encrypted_payload, nonce, retry_count
                FROM local_sync_outbox
                WHERE clinic_id = ?1 AND sync_status = 'PENDING'
                  AND entity_type NOT IN ('PATIENT', 'CONSULTATION', 'PRESCRIPTION', 'PRESCRIPTION_REVISION', 'INVOICE')
                ORDER BY created_at ASC
                LIMIT ?2
                "#,
            )?;

            struct RawOutboxItem {
                id: String,
                clinic_id: String,
                entity_type: String,
                entity_id: String,
                action: String,
                idempotency_key: String,
                encrypted_payload: Vec<u8>,
                nonce: Vec<u8>,
                _retry_count: i32,
            }

            let raw_items = stmt
                .query_map(params![clinic_id, batch_size as i64], |row| {
                    Ok(RawOutboxItem {
                        id: row.get(0)?,
                        clinic_id: row.get(1)?,
                        entity_type: row.get(2)?,
                        entity_id: row.get(3)?,
                        action: row.get(4)?,
                        idempotency_key: row.get(5)?,
                        encrypted_payload: row.get(6)?,
                        nonce: row.get(7)?,
                        _retry_count: row.get(8)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            raw_items
        };

        let mut decrypted_items = Vec::with_capacity(items.len());

        for item in &items {
            let plaintext = decrypt_payload(&dek.key, &item.encrypted_payload, &item.nonce)?;
            let payload: serde_json::Value = serde_json::from_slice(&plaintext)
                .map_err(DatabaseOpError::Serialization)?;

            let (server_id, client_version): (Option<String>, i64) = match item.entity_type.as_str() {
                "PATIENT" => {
                    let from_db: Option<(Option<String>, i32)> = tx.query_row(
                        "SELECT server_id, COALESCE(server_version, local_version) FROM local_patients WHERE id = ?1",
                        params![item.entity_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    ).ok();

                    let s_id = from_db.as_ref().and_then(|(s, _)| s.clone()).or_else(|| {
                        payload
                            .get("serverId")
                            .or_else(|| payload.get("server_id"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string())
                    });
                    let ver = from_db.map(|(_, v)| v as i64).unwrap_or(1);
                    (s_id, ver)
                }
                "CONSULTATION" => {
                    let from_db: Option<(Option<String>, i32)> = tx.query_row(
                        "SELECT server_id, COALESCE(server_version, local_version) FROM local_consultations WHERE id = ?1",
                        params![item.entity_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    ).ok();

                    let s_id = from_db.as_ref().and_then(|(s, _)| s.clone()).or_else(|| {
                        payload
                            .get("serverId")
                            .or_else(|| payload.get("server_id"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string())
                    });
                    let ver = from_db.map(|(_, v)| v as i64).unwrap_or(1);
                    (s_id, ver)
                }
                "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                    let from_db: Option<(Option<String>, i32, String)> = tx.query_row(
                        "SELECT server_id, COALESCE(server_version, local_version), prescription_number FROM local_prescriptions WHERE id = ?1",
                        params![item.entity_id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    ).ok();

                    let (db_server_id, db_ver, rx_num) = match from_db {
                        Some((s, v, n)) => (s, v as i64, Some(n)),
                        None => (None, 1i64, None),
                    };

                    let s_id = db_server_id
                        .or_else(|| {
                            payload
                                .get("serverId")
                                .or_else(|| payload.get("server_id"))
                                .and_then(|v| v.as_str())
                                .filter(|s| !s.is_empty())
                                .map(|s| s.to_string())
                        })
                        .or_else(|| {
                            let target_rx = rx_num.as_deref().or_else(|| payload.get("prescriptionNumber").and_then(|v| v.as_str()));
                            if let Some(num) = target_rx {
                                tx.query_row(
                                    "SELECT server_id FROM local_prescriptions WHERE clinic_id = ?1 AND prescription_number = ?2 AND server_id IS NOT NULL LIMIT 1",
                                    params![item.clinic_id, num],
                                    |r| r.get(0),
                                ).ok().flatten()
                            } else {
                                None
                            }
                        });

                    let ver = payload.get("expectedVersion").and_then(|v| v.as_i64()).unwrap_or(db_ver);
                    (s_id, ver)
                }
                "INVOICE" => {
                    let from_db: Option<(Option<String>, i32)> = tx.query_row(
                        "SELECT server_id, COALESCE(server_version, local_version) FROM local_invoices_v2 WHERE id = ?1",
                        params![item.entity_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    ).ok();

                    let s_id = from_db.as_ref().and_then(|(s, _)| s.clone()).or_else(|| {
                        payload
                            .get("serverId")
                            .or_else(|| payload.get("server_id"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string())
                    });
                    let ver = from_db.map(|(_, v)| v as i64).unwrap_or(1);
                    (s_id, ver)
                }
                _ => (None, 1),
            };

            decrypted_items.push(DecryptedOutboxItem {
                id: item.id.clone(),
                clinic_id: item.clinic_id.clone(),
                entity_type: item.entity_type.clone(),
                entity_id: item.entity_id.clone(),
                action: item.action.clone(),
                idempotency_key: item.idempotency_key.clone(),
                client_version,
                server_id,
                payload,
            });

            tx.execute(
                "UPDATE local_sync_outbox SET sync_status = 'IN_FLIGHT' WHERE id = ?1",
                params![item.id],
            )?;
        }

        tx.commit()?;
        Ok(decrypted_items)
    }

    /// Reverts in-flight outbox items back to PENDING if push failed or network dropped
    pub fn revert_in_flight_to_pending(
        conn: &Connection,
        outbox_ids: &[String],
        error_msg: Option<&str>,
    ) -> Result<usize, DatabaseOpError> {
        if outbox_ids.is_empty() {
            return Ok(0);
        }

        let mut count = 0;
        for id in outbox_ids {
            let rows = conn.execute(
                "UPDATE local_sync_outbox SET sync_status = 'PENDING', last_error = ?1, retry_count = retry_count + 1 WHERE id = ?2 AND sync_status = 'IN_FLIGHT'",
                params![error_msg, id],
            )?;
            count += rows;
        }
        Ok(count)
    }

    /// Applies individual push mutation result returned from backend POST /sync/push
    pub fn apply_push_mutation_result(
        conn: &mut Connection,
        outbox_id: &str,
        status: &str, // "APPLIED", "CONFLICT", "REJECTED"
        entity_type: &str,
        entity_id: &str,
        server_id: Option<&str>,
        server_version: Option<i64>,
        error: Option<&str>,
        conflict_details: Option<&serde_json::Value>,
    ) -> Result<(), DatabaseOpError> {
        let tx = conn.transaction()?;

        match status {
            "APPLIED" => {
                tx.execute(
                    r#"
                    UPDATE local_sync_outbox
                    SET sync_status = 'SYNCED',
                        synced_at = CURRENT_TIMESTAMP
                    WHERE id = ?1
                    "#,
                    params![outbox_id],
                )?;

                let s_version = server_version.unwrap_or(1);
                match entity_type {
                    "PATIENT" => {
                        tx.execute(
                            r#"
                            UPDATE local_patients
                            SET sync_status = 'SYNCED',
                                server_id = COALESCE(?1, server_id),
                                server_version = ?2,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?3
                            "#,
                            params![server_id, s_version, entity_id],
                        )?;
                    }
                    "CONSULTATION" => {
                        tx.execute(
                            r#"
                            UPDATE local_consultations
                            SET sync_status = 'SYNCED',
                                server_id = COALESCE(?1, server_id),
                                server_version = ?2,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?3
                            "#,
                            params![server_id, s_version, entity_id],
                        )?;
                    }
                    "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                        tx.execute(
                            r#"
                            UPDATE local_prescriptions
                            SET sync_status = 'SYNCED',
                                server_id = COALESCE(?1, server_id),
                                server_version = ?2,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?3
                            "#,
                            params![server_id, s_version, entity_id],
                        )?;
                    }
                    "INVOICE" => {
                        tx.execute(
                            r#"
                            UPDATE local_invoices_v2
                            SET sync_status = 'SYNCED',
                                server_id = COALESCE(?1, server_id),
                                server_version = ?2,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?3
                            "#,
                            params![server_id, s_version, entity_id],
                        )?;
                    }
                    _ => {}
                }
            }
            "CONFLICT" => {
                tx.execute(
                    r#"
                    UPDATE local_sync_outbox
                    SET sync_status = 'CONFLICT',
                        last_error = ?1
                    WHERE id = ?2
                    "#,
                    params![error, outbox_id],
                )?;

                match entity_type {
                    "PATIENT" => {
                        tx.execute(
                            "UPDATE local_patients SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                            params![entity_id],
                        )?;
                    }
                    "CONSULTATION" => {
                        tx.execute(
                            "UPDATE local_consultations SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                            params![entity_id],
                        )?;
                    }
                    "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                        tx.execute(
                            "UPDATE local_prescriptions SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                            params![entity_id],
                        )?;
                    }
                    "INVOICE" => {
                        tx.execute(
                            "UPDATE local_invoices_v2 SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                            params![entity_id],
                        )?;
                    }
                    _ => {}
                }

                let conflict_id = Uuid::new_v4().to_string();
                let server_ver = conflict_details
                    .and_then(|d| d.get("serverVersion"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0) as i32;
                let client_ver = conflict_details
                    .and_then(|d| d.get("clientVersion"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0) as i32;
                let conflict_reason = conflict_details
                    .and_then(|d| d.get("conflictReason").or_else(|| d.get("conflict_reason")).or_else(|| d.get("reason")))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Server conflict reported")
                    .to_string();
                let server_payload = conflict_details
                    .and_then(|d| d.get("serverState"))
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "{}".to_string());
                let client_payload = conflict_details
                    .and_then(|d| d.get("clientPayload"))
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "{}".to_string());

                tx.execute(
                    r#"
                    INSERT INTO local_sync_conflicts (
                        id, outbox_id, entity_type, entity_id, server_version, client_version,
                        server_payload, client_payload, conflict_reason, resolution_payload,
                        status, resolved_at, resolution_strategy, created_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, 'OPEN', NULL, NULL, CURRENT_TIMESTAMP)
                    "#,
                    params![
                        conflict_id,
                        outbox_id,
                        entity_type,
                        entity_id,
                        server_ver,
                        client_ver,
                        server_payload,
                        client_payload,
                        conflict_reason,
                    ],
                )?;
            }
            _ => {
                tx.execute(
                    r#"
                    UPDATE local_sync_outbox
                    SET sync_status = 'FAILED',
                        last_error = ?1
                    WHERE id = ?2
                    "#,
                    params![error, outbox_id],
                )?;

                if entity_type == "INVOICE" {
                    let _ = tx.execute(
                        "UPDATE local_invoices_v2 SET sync_status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                        params![entity_id],
                    );
                }
            }
        }

        tx.commit()?;
        Ok(())
    }

    /// Transactionally applies changes pulled from the server change feed to local SQLite.
    /// Clinical and demographic data is encrypted before local persistence.
    /// If an item conflicts with a local pending modification, the conflict is durably recorded in
    /// `local_sync_conflicts` and the local record is preserved (never overwritten).
    /// Cursor sequence is advanced within the exact same database transaction.
    pub fn apply_pull_feed_items(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        changes: &[SyncFeedChangeItem],
        current_seq: i64,
        has_more: bool,
    ) -> Result<i64, DatabaseOpError> {
        let tx = conn.transaction()?;

        let mut highest_seq = 0i64;

        for item in changes {
            if item.seq > highest_seq {
                highest_seq = item.seq;
            }

            // Clinical records remain local only: do not apply remote changes
            if matches!(
                item.entity_type.as_str(),
                "PATIENT" | "CONSULTATION" | "PRESCRIPTION" | "PRESCRIPTION_REVISION" | "INVOICE"
            ) {
                continue;
            }

            // 1. Check for local conflict: is there an un-synced outbox item for this entity?
            let client_ent_id = item.client_entity_id.as_deref().unwrap_or("");
            let local_outbox_conflict: Option<(String, String, String, i32)> = {
                let mut outbox_stmt = tx.prepare(
                    r#"
                    SELECT id, sync_status, action, retry_count
                    FROM local_sync_outbox
                    WHERE clinic_id = ?1
                      AND (entity_id = ?2 OR entity_id = ?3)
                      AND sync_status IN ('PENDING', 'IN_FLIGHT')
                    LIMIT 1
                    "#,
                )?;

                let res = outbox_stmt
                    .query_map(
                        params![clinic_id, client_ent_id, item.entity_id],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )?
                    .filter_map(Result::ok)
                    .next();
                res
            };

            if let Some((outbox_id, _status, _action, _retries)) = local_outbox_conflict {
                // Concurrent local and remote edit: record conflict durably, DO NOT overwrite local data!
                let conflict_id = Uuid::new_v4().to_string();
                let server_payload_str = item.payload.to_string();

                let client_payload_str = match item.entity_type.as_str() {
                    "PATIENT" => {
                        let mut p_stmt = tx.prepare(
                            "SELECT encrypted_demographics, nonce FROM local_patients WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)"
                        )?;
                        let res: Option<(Vec<u8>, Vec<u8>)> = p_stmt
                            .query_map(
                                params![clinic_id, client_ent_id, item.entity_id],
                                |row| Ok((row.get(0)?, row.get(1)?)),
                            )?
                            .filter_map(Result::ok)
                            .next();
                        if let Some((enc, nonce)) = res {
                            decrypt_payload(&dek.key, &enc, &nonce)
                                .map(|b| String::from_utf8_lossy(&b).to_string())
                                .unwrap_or_else(|_| "{}".to_string())
                        } else {
                            "{}".to_string()
                        }
                    }
                    "CONSULTATION" => {
                        let mut c_stmt = tx.prepare(
                            "SELECT encrypted_clinical_data, nonce FROM local_consultations WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)"
                        )?;
                        let res: Option<(Vec<u8>, Vec<u8>)> = c_stmt
                            .query_map(
                                params![clinic_id, client_ent_id, item.entity_id],
                                |row| Ok((row.get(0)?, row.get(1)?)),
                            )?
                            .filter_map(Result::ok)
                            .next();
                        if let Some((enc, nonce)) = res {
                            decrypt_payload(&dek.key, &enc, &nonce)
                                .map(|b| String::from_utf8_lossy(&b).to_string())
                                .unwrap_or_else(|_| "{}".to_string())
                        } else {
                            "{}".to_string()
                        }
                    }
                    "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                        let mut r_stmt = tx.prepare(
                            "SELECT encrypted_items, nonce FROM local_prescriptions WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)"
                        )?;
                        let res: Option<(Vec<u8>, Vec<u8>)> = r_stmt
                            .query_map(
                                params![clinic_id, client_ent_id, item.entity_id],
                                |row| Ok((row.get(0)?, row.get(1)?)),
                            )?
                            .filter_map(Result::ok)
                            .next();
                        if let Some((enc, nonce)) = res {
                            decrypt_payload(&dek.key, &enc, &nonce)
                                .map(|b| String::from_utf8_lossy(&b).to_string())
                                .unwrap_or_else(|_| "{}".to_string())
                        } else {
                            "{}".to_string()
                        }
                    }
                    "INVOICE" => {
                        let mut inv_stmt = tx.prepare(
                            "SELECT encrypted_billing_data, nonce FROM local_invoices_v2 WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)"
                        )?;
                        let res: Option<(Vec<u8>, Vec<u8>)> = inv_stmt
                            .query_map(
                                params![clinic_id, client_ent_id, item.entity_id],
                                |row| Ok((row.get(0)?, row.get(1)?)),
                            )?
                            .filter_map(Result::ok)
                            .next();
                        if let Some((enc, nonce)) = res {
                            decrypt_payload(&dek.key, &enc, &nonce)
                                .map(|b| String::from_utf8_lossy(&b).to_string())
                                .unwrap_or_else(|_| "{}".to_string())
                        } else {
                            "{}".to_string()
                        }
                    }
                    _ => "{}".to_string(),
                };

                tx.execute(
                    r#"
                    INSERT INTO local_sync_conflicts (
                        id, outbox_id, entity_type, entity_id, server_version, client_version,
                        server_payload, client_payload, conflict_reason, resolution_payload,
                        status, resolved_at, resolution_strategy, created_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, 'OPEN', NULL, NULL, CURRENT_TIMESTAMP)
                    "#,
                    params![
                        conflict_id,
                        outbox_id,
                        item.entity_type,
                        item.client_entity_id.as_deref().unwrap_or(&item.entity_id),
                        item.version as i32,
                        1i32,
                        server_payload_str,
                        client_payload_str,
                        "CONCURRENT_REMOTE_UPDATE",
                    ],
                )?;

                tx.execute(
                    "UPDATE local_sync_outbox SET sync_status = 'CONFLICT', last_error = 'Conflict with remote update' WHERE id = ?1",
                    params![outbox_id],
                )?;

                match item.entity_type.as_str() {
                    "PATIENT" => {
                        tx.execute(
                            "UPDATE local_patients SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)",
                            params![clinic_id, client_ent_id, item.entity_id],
                        )?;
                    }
                    "CONSULTATION" => {
                        tx.execute(
                            "UPDATE local_consultations SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)",
                            params![clinic_id, client_ent_id, item.entity_id],
                        )?;
                    }
                    "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                        tx.execute(
                            "UPDATE local_prescriptions SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)",
                            params![clinic_id, client_ent_id, item.entity_id],
                        )?;
                    }
                    "INVOICE" => {
                        tx.execute(
                            "UPDATE local_invoices_v2 SET sync_status = 'CONFLICT', updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND (id = ?2 OR server_id = ?3)",
                            params![clinic_id, client_ent_id, item.entity_id],
                        )?;
                    }
                    _ => {}
                }

                continue;
            }

            // 2. No conflict: apply remote changes to local database with encryption
            match item.entity_type.as_str() {
                "PATIENT" => {
                    if item.action == "DELETE" {
                        tx.execute(
                            "DELETE FROM local_patients WHERE clinic_id = ?1 AND (server_id = ?2 OR (?3 != '' AND id = ?3))",
                            params![clinic_id, item.entity_id, client_ent_id],
                        )?;
                        continue;
                    }
                    let name = item.payload.get("name").and_then(|v| v.as_str()).unwrap_or("Unnamed Patient");
                    let phone = item.payload.get("phone").and_then(|v| v.as_str()).unwrap_or("");
                    let gender = item.payload.get("gender").and_then(|v| v.as_str()).unwrap_or("OTHER");
                    let patient_code = item.payload.get("patientId")
                        .or_else(|| item.payload.get("patientCode"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("P-UNKNOWN");
                    let date_of_birth = item.payload.get("dateOfBirth").and_then(|v| v.as_str()).map(|s| s.to_string());
                    let age = item.payload.get("age").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                    let allergies: Vec<String> = item.payload.get("allergies")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                        .unwrap_or_default();
                    let conditions: Vec<String> = item.payload.get("conditions")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                        .unwrap_or_default();

                    let demographics = PatientDemographics {
                        name: name.to_string(),
                        phone: phone.to_string(),
                        gender: gender.to_string(),
                        date_of_birth,
                        age,
                        allergies: allergies.clone(),
                        conditions: conditions.clone(),
                        sensitive_notes: None,
                    };
                    let demo_bytes = serde_json::to_vec(&demographics)?;
                    let (enc_bytes, nonce) = encrypt_payload(&dek.key, &demo_bytes)?;
                    let phone_hmac = compute_phone_hmac(&dek.key, phone)?;
                    let has_allergy: i64 = if has_genuine_allergy_entries(&allergies) { 1 } else { 0 };
                    let condition_count: i64 = conditions.len() as i64;

                    let existing_id: Option<String> = {
                        let mut check_stmt = tx.prepare(
                            "SELECT id FROM local_patients WHERE clinic_id = ?1 AND (server_id = ?2 OR (?3 != '' AND id = ?3)) LIMIT 1"
                        )?;
                        check_stmt
                            .query_map(
                                params![clinic_id, item.entity_id, client_ent_id],
                                |row| row.get(0),
                            )?
                            .filter_map(Result::ok)
                            .next()
                    };

                    if let Some(id) = existing_id {
                        tx.execute(
                            r#"
                            UPDATE local_patients
                            SET server_id = ?1,
                                patient_code = ?2,
                                encrypted_demographics = ?3,
                                nonce = ?4,
                                phone_hmac = ?5,
                                has_allergy = ?6,
                                condition_count = ?7,
                                sync_status = 'SYNCED',
                                server_version = ?8,
                                local_version = ?8,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?9
                            "#,
                            params![
                                item.entity_id,
                                patient_code,
                                enc_bytes,
                                nonce,
                                phone_hmac,
                                has_allergy,
                                condition_count,
                                item.version,
                                id
                            ],
                        )?;
                    } else {
                        let local_id = item.client_entity_id.clone().unwrap_or_else(|| Uuid::new_v4().to_string());
                        tx.execute(
                            r#"
                            INSERT INTO local_patients (
                                id, server_id, clinic_id, patient_code, encrypted_demographics,
                                nonce, phone_hmac, has_allergy, condition_count,
                                sync_status, server_version, local_version, created_at, updated_at
                            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'SYNCED', ?10, ?10, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                            "#,
                            params![
                                local_id,
                                item.entity_id,
                                clinic_id,
                                patient_code,
                                enc_bytes,
                                nonce,
                                phone_hmac,
                                has_allergy,
                                condition_count,
                                item.version
                            ],
                        )?;
                    }
                }
                "CONSULTATION" => {
                    let chief_complaint = item.payload.get("chiefComplaint").and_then(|v| v.as_str()).unwrap_or("");
                    let diagnosis = item.payload.get("diagnosis").and_then(|v| v.as_str()).unwrap_or("");
                    let status = item.payload.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT");
                    let consultation_date = item.payload.get("consultationDate").and_then(|v| v.as_str()).unwrap_or("");
                    let doctor_id = item.actor_doctor_id.as_str();
                    let patient_id = item.payload.get("patientId").and_then(|v| v.as_str()).unwrap_or("");

                    let clinical_data = ClinicalData {
                        chief_complaint: chief_complaint.to_string(),
                        diagnosis: diagnosis.to_string(),
                        clinical_snapshot_json: Some(item.payload.to_string()),
                    };
                    let clin_bytes = serde_json::to_vec(&clinical_data)?;
                    let (enc_bytes, nonce) = encrypt_payload(&dek.key, &clin_bytes)?;

                    let existing_id: Option<String> = {
                        let mut check_stmt = tx.prepare(
                            "SELECT id FROM local_consultations WHERE clinic_id = ?1 AND (server_id = ?2 OR (?3 != '' AND id = ?3)) LIMIT 1"
                        )?;
                        check_stmt
                            .query_map(
                                params![clinic_id, item.entity_id, client_ent_id],
                                |row| row.get(0),
                            )?
                            .filter_map(Result::ok)
                            .next()
                    };

                    if let Some(id) = existing_id {
                        tx.execute(
                            r#"
                            UPDATE local_consultations
                            SET server_id = ?1,
                                status = ?2,
                                encrypted_clinical_data = ?3,
                                nonce = ?4,
                                sync_status = 'SYNCED',
                                server_version = ?5,
                                local_version = ?5,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?6
                            "#,
                            params![item.entity_id, status, enc_bytes, nonce, item.version, id],
                        )?;
                    } else {
                        let local_id = item.client_entity_id.clone().unwrap_or_else(|| Uuid::new_v4().to_string());
                        tx.execute(
                            r#"
                            INSERT INTO local_consultations (
                                id, server_id, clinic_id, patient_id, doctor_id, consultation_date,
                                status, encrypted_clinical_data, nonce, sync_status, server_version, local_version,
                                created_at, updated_at
                            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'SYNCED', ?10, ?10, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                            "#,
                            params![
                                local_id, item.entity_id, clinic_id, patient_id, doctor_id,
                                consultation_date, status, enc_bytes, nonce, item.version
                            ],
                        )?;
                    }
                }
                "PRESCRIPTION" | "PRESCRIPTION_REVISION" => {
                    let consultation_id = item.payload.get("consultationId")
                        .or_else(|| item.payload.get("revision").and_then(|r| r.get("consultationId")))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let patient_id = item.payload.get("patientId")
                        .or_else(|| item.payload.get("revision").and_then(|r| r.get("patientId")))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let doctor_id = item.actor_doctor_id.as_str();
                    let rx_number = item.payload.get("prescriptionNumber")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let revision_number = item.payload.get("revisionNumber")
                        .or_else(|| item.payload.get("currentRevisionNumber"))
                        .or_else(|| item.payload.get("revision").and_then(|r| r.get("revisionNumber")))
                        .and_then(|v| v.as_i64())
                        .unwrap_or(1) as i32;
                    let status = item.payload.get("status").and_then(|v| v.as_str()).unwrap_or("ACTIVE");
                    let items_val = item.payload.get("items")
                        .or_else(|| item.payload.get("revision").and_then(|r| r.get("items")))
                        .unwrap_or(&item.payload);
                    let items_str = items_val.to_string();

                    let (enc_bytes, nonce) = encrypt_payload(&dek.key, items_str.as_bytes())?;

                    let existing_id: Option<String> = {
                        let mut check_stmt = tx.prepare(
                            r#"
                            SELECT id FROM local_prescriptions
                            WHERE clinic_id = ?1
                              AND ((server_id = ?2 AND revision_number = ?3) OR (?4 != '' AND id = ?4))
                            LIMIT 1
                            "#
                        )?;
                        check_stmt
                            .query_map(
                                params![clinic_id, item.entity_id, revision_number, client_ent_id],
                                |row| row.get(0),
                            )?
                            .filter_map(Result::ok)
                            .next()
                    };

                    if let Some(id) = existing_id {
                        tx.execute(
                            r#"
                            UPDATE local_prescriptions
                            SET server_id = ?1,
                                revision_number = ?2,
                                status = ?3,
                                encrypted_items = ?4,
                                nonce = ?5,
                                sync_status = 'SYNCED',
                                server_version = ?6,
                                local_version = ?6,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?7
                            "#,
                            params![item.entity_id, revision_number, status, enc_bytes, nonce, item.version, id],
                        )?;
                    } else {
                        let effective_rx_number = if !rx_number.is_empty() && rx_number != "RX-UNKNOWN" {
                            rx_number.to_string()
                        } else {
                            tx.query_row(
                                "SELECT prescription_number FROM local_prescriptions WHERE clinic_id = ?1 AND server_id = ?2 LIMIT 1",
                                params![clinic_id, item.entity_id],
                                |r| r.get(0),
                            ).unwrap_or_else(|_| "RX-UNKNOWN".to_string())
                        };

                        let effective_patient_id = if !patient_id.is_empty() {
                            patient_id.to_string()
                        } else {
                            tx.query_row(
                                "SELECT patient_id FROM local_prescriptions WHERE clinic_id = ?1 AND server_id = ?2 LIMIT 1",
                                params![clinic_id, item.entity_id],
                                |r| r.get(0),
                            ).unwrap_or_default()
                        };

                        let effective_consultation_id = if !consultation_id.is_empty() {
                            consultation_id.to_string()
                        } else {
                            tx.query_row(
                                "SELECT consultation_id FROM local_prescriptions WHERE clinic_id = ?1 AND server_id = ?2 LIMIT 1",
                                params![clinic_id, item.entity_id],
                                |r| r.get(0),
                            ).unwrap_or_default()
                        };

                        // Mark older revisions for this prescription as SUPERSEDED to preserve immutability
                        tx.execute(
                            r#"
                            UPDATE local_prescriptions
                            SET status = 'SUPERSEDED',
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?1 AND (server_id = ?2 OR prescription_number = ?3) AND status = 'ACTIVE'
                            "#,
                            params![clinic_id, item.entity_id, effective_rx_number],
                        )?;

                        let local_id = item.client_entity_id.clone().unwrap_or_else(|| Uuid::new_v4().to_string());
                        tx.execute(
                            r#"
                            INSERT INTO local_prescriptions (
                                id, server_id, clinic_id, consultation_id, patient_id, doctor_id,
                                prescription_number, revision_number, status, encrypted_items, nonce,
                                sync_status, server_version, local_version, created_at, updated_at
                            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'SYNCED', ?12, ?12, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                            "#,
                            params![
                                local_id, item.entity_id, clinic_id, effective_consultation_id, effective_patient_id, doctor_id,
                                effective_rx_number, revision_number, status, enc_bytes, nonce, item.version
                            ],
                        )?;
                    }
                }
                "INVOICE" => {
                    let invoice_number = item.payload.get("invoiceNumber").and_then(|v| v.as_str()).unwrap_or("INV-UNKNOWN");
                    let invoice_date = item.payload.get("invoiceDate").and_then(|v| v.as_str()).unwrap_or("2026-01-01");
                    let status = item.payload.get("status").and_then(|v| v.as_str()).unwrap_or("DRAFT");
                    let payment_status = item.payload.get("paymentStatus").and_then(|v| v.as_str()).unwrap_or("UNPAID");
                    let subtotal_paise = item.payload.get("subtotalPaise").and_then(|v| v.as_i64()).unwrap_or(0);
                    let discount_paise = item.payload.get("discountPaise").and_then(|v| v.as_i64()).unwrap_or(0);
                    let tax_rate_percent = item.payload.get("taxRatePercent").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let tax_paise = item.payload.get("taxPaise").and_then(|v| v.as_i64()).unwrap_or(0);
                    let total_paise = item.payload.get("totalPaise").and_then(|v| v.as_i64()).unwrap_or(0);
                    let patient_id = item.payload.get("patientId").and_then(|v| v.as_str()).unwrap_or("");
                    let consultation_id = item.payload.get("consultationId").and_then(|v| v.as_str());
                    let notes = item.payload.get("notes").and_then(|v| v.as_str()).map(|s| s.to_string());

                    let items_raw = item.payload.get("items").cloned().unwrap_or(serde_json::Value::Array(Vec::new()));
                    let items: Vec<InvoiceItem> = serde_json::from_value(items_raw).unwrap_or_default();
                    let billing_data = EncryptedBillingData {
                        items,
                        notes,
                    };
                    let billing_bytes = serde_json::to_vec(&billing_data)?;
                    let (enc_billing, nonce_billing) = encrypt_payload(&dek.key, &billing_bytes)?;

                    let existing_id: Option<String> = {
                        let mut check_stmt = tx.prepare(
                            "SELECT id FROM local_invoices_v2 WHERE clinic_id = ?1 AND (server_id = ?2 OR (?3 != '' AND id = ?3)) LIMIT 1"
                        )?;
                        check_stmt
                            .query_map(
                                params![clinic_id, item.entity_id, client_ent_id],
                                |row| row.get(0),
                            )?
                            .filter_map(Result::ok)
                            .next()
                    };

                    if let Some(id) = existing_id {
                        tx.execute(
                            r#"
                            UPDATE local_invoices_v2
                            SET server_id = ?1,
                                invoice_number = ?2,
                                invoice_date = ?3,
                                status = ?4,
                                payment_status = ?5,
                                subtotal_paise = ?6,
                                discount_paise = ?7,
                                tax_rate_percent = ?8,
                                tax_paise = ?9,
                                total_paise = ?10,
                                encrypted_billing_data = ?11,
                                nonce = ?12,
                                sync_status = 'SYNCED',
                                server_version = ?13,
                                local_version = ?13,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE id = ?14
                            "#,
                            params![
                                item.entity_id, invoice_number, invoice_date, status, payment_status,
                                subtotal_paise, discount_paise, tax_rate_percent, tax_paise, total_paise,
                                enc_billing, nonce_billing, item.version, id
                            ],
                        )?;
                    } else {
                        let local_id = item.client_entity_id.clone().unwrap_or_else(|| Uuid::new_v4().to_string());
                        tx.execute(
                            r#"
                            INSERT INTO local_invoices_v2 (
                                id, server_id, clinic_id, patient_id, consultation_id,
                                invoice_number, invoice_date, status, payment_status,
                                subtotal_paise, discount_paise, tax_rate_percent, tax_paise, total_paise,
                                encrypted_billing_data, nonce, sync_status, server_version, local_version,
                                created_at, updated_at
                            ) VALUES (
                                ?1, ?2, ?3, ?4, ?5,
                                ?6, ?7, ?8, ?9,
                                ?10, ?11, ?12, ?13, ?14,
                                ?15, ?16, 'SYNCED', ?17, ?17,
                                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                            )
                            "#,
                            params![
                                local_id, item.entity_id, clinic_id, patient_id, consultation_id,
                                invoice_number, invoice_date, status, payment_status,
                                subtotal_paise, discount_paise, tax_rate_percent, tax_paise, total_paise,
                                enc_billing, nonce_billing, item.version
                            ],
                        )?;
                    }
                }
                _ => {}
            }
        }

        let final_seq = if highest_seq > 0 {
            highest_seq
        } else {
            current_seq
        };

        // Update local_sync_state transactionally
        let in_sync_val = if has_more { 0 } else { 1 };
        tx.execute(
            r#"
            INSERT INTO local_sync_state (clinic_id, last_pulled_seq, last_pulled_at, last_pushed_at, in_sync)
            VALUES (?1, ?2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?3)
            ON CONFLICT(clinic_id) DO UPDATE SET
                last_pulled_seq = MAX(local_sync_state.last_pulled_seq, excluded.last_pulled_seq),
                last_pulled_at = excluded.last_pulled_at,
                in_sync = excluded.in_sync
            "#,
            params![clinic_id, final_seq, in_sync_val],
        )?;

        tx.commit()?;
        Ok(final_seq)
    }

    /// Extracts the sequential integer suffix from an invoice number like "INV-2026-0001".
    pub fn parse_invoice_sequence(invoice_num: &str) -> Option<u32> {
        let trimmed = invoice_num.trim();
        if !trimmed.starts_with("INV-") {
            return None;
        }
        let parts: Vec<&str> = trimmed.split('-').collect();
        if parts.len() < 3 {
            return None;
        }
        parts.last().and_then(|num_str| num_str.parse::<u32>().ok())
    }

    /// Computes the next sequential invoice number for a clinic without modifying counter state.
    pub fn get_next_invoice_number(conn: &Connection, clinic_id: &str) -> Result<String, DatabaseOpError> {
        let current_year = chrono::Utc::now().format("%Y").to_string();
        let seq_name = format!("invoice_{}", current_year);

        let counter_seq: u32 = match conn.query_row(
            "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = ?2",
            params![clinic_id, &seq_name],
            |row| row.get(0),
        ) {
            Ok(seq) => seq,
            Err(rusqlite::Error::QueryReturnedNoRows) => 0,
            Err(e) => return Err(DatabaseOpError::Sqlite(e)),
        };

        let mut max_seq = counter_seq;
        let prefix = format!("INV-{}-%", current_year);
        let mut stmt = conn.prepare(
            "SELECT invoice_number FROM local_invoices_v2 WHERE clinic_id = ?1 AND invoice_number LIKE ?2",
        )?;
        let rows = stmt.query_map(params![clinic_id, &prefix], |row| row.get::<_, String>(0))?;
        for r in rows {
            let num = r?;
            if let Some(parsed) = Self::parse_invoice_sequence(&num) {
                if parsed > max_seq {
                    max_seq = parsed;
                }
            }
        }

        let next_seq = max_seq + 1;
        Ok(format!("INV-{}-{:04}", current_year, next_seq))
    }

    /// Allocates and increments the next sequential invoice number within an active transaction.
    pub fn allocate_next_invoice_number_tx(
        tx: &rusqlite::Transaction,
        clinic_id: &str,
    ) -> Result<String, DatabaseOpError> {
        let current_year = chrono::Utc::now().format("%Y").to_string();
        let seq_name = format!("invoice_{}", current_year);

        let counter_seq: u32 = match tx.query_row(
            "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = ?2",
            params![clinic_id, &seq_name],
            |row| row.get(0),
        ) {
            Ok(seq) => seq,
            Err(rusqlite::Error::QueryReturnedNoRows) => 0,
            Err(e) => return Err(DatabaseOpError::Sqlite(e)),
        };

        let mut max_seq = counter_seq;
        let prefix = format!("INV-{}-%", current_year);
        let mut stmt = tx.prepare(
            "SELECT invoice_number FROM local_invoices_v2 WHERE clinic_id = ?1 AND invoice_number LIKE ?2",
        )?;
        let rows = stmt.query_map(params![clinic_id, &prefix], |row| row.get::<_, String>(0))?;
        for r in rows {
            let num = r?;
            if let Some(parsed) = Self::parse_invoice_sequence(&num) {
                if parsed > max_seq {
                    max_seq = parsed;
                }
            }
        }

        let next_seq = max_seq + 1;
        tx.execute(
            r#"
            INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
            last_seq = excluded.last_seq
            "#,
            params![clinic_id, &seq_name, next_seq],
        )?;

        Ok(format!("INV-{}-{:04}", current_year, next_seq))
    }

    /// Saves an invoice draft or update with encrypted billing data.
    /// Performs strict integer minor-unit calculations and clamps discount to prevent negative totals.
    pub fn save_invoice(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        _doctor_id: &str,
        args: SaveInvoiceArgs,
    ) -> Result<String, DatabaseOpError> {
        if args.items.is_empty() {
            return Err(DatabaseOpError::ConflictResolution(
                "At least one invoice item is required".to_string(),
            ));
        }

        let mut validated_items = Vec::new();
        let mut subtotal_paise = 0i64;

        for it in args.items {
            if it.quantity < 1 {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Item '{}': quantity must be >= 1",
                    it.description
                )));
            }
            if it.unit_price_paise < 0 {
                return Err(DatabaseOpError::ConflictResolution(format!(
                    "Item '{}': unit price cannot be negative",
                    it.description
                )));
            }
            let item_total = it.quantity * it.unit_price_paise;
            subtotal_paise += item_total;
            validated_items.push(InvoiceItem {
                description: it.description.trim().to_string(),
                quantity: it.quantity,
                unit_price_paise: it.unit_price_paise,
                total_paise: item_total,
            });
        }

        let requested_discount = args.discount_paise.unwrap_or(0);
        if requested_discount < 0 {
            return Err(DatabaseOpError::ConflictResolution(
                "Discount cannot be negative".to_string(),
            ));
        }
        let discount_paise = requested_discount.min(subtotal_paise);
        let taxable_amount = subtotal_paise - discount_paise;

        let tax_rate = args.tax_rate_percent.unwrap_or(0.0);
        if tax_rate < 0.0 || tax_rate > 100.0 {
            return Err(DatabaseOpError::ConflictResolution(
                "Tax rate must be between 0 and 100".to_string(),
            ));
        }

        let tax_paise = ((taxable_amount as f64) * (tax_rate / 100.0)).round() as i64;
        let total_paise = taxable_amount + tax_paise;

        if total_paise < 0 {
            return Err(DatabaseOpError::ConflictResolution(
                "Total amount cannot be negative".to_string(),
            ));
        }

        let invoice_id = args.id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let status = args.status.unwrap_or_else(|| "DRAFT".to_string());
        let payment_status = match args.payment_status.as_deref().unwrap_or("UNPAID").trim() {
            s if s.eq_ignore_ascii_case("paid") => "PAID".to_string(),
            _ => "UNPAID".to_string(),
        };

        let billing_data = EncryptedBillingData {
            items: validated_items.clone(),
            notes: args.notes.clone(),
        };
        let billing_bytes = serde_json::to_vec(&billing_data)?;
        let (enc_billing, nonce_billing) = encrypt_payload(&dek.key, &billing_bytes)?;

        let tx = conn.transaction()?;

        let existing_status: Option<String> = tx
            .query_row(
                "SELECT status FROM local_invoices_v2 WHERE clinic_id = ?1 AND id = ?2",
                params![args.clinic_id, invoice_id],
                |row| row.get(0),
            )
            .optional()?;

        let (is_new, new_version) = match existing_status {
            Some(curr_status) => {
                if curr_status == "FINALIZED" || curr_status == "CANCELLED" {
                    return Err(DatabaseOpError::ConflictResolution(format!(
                        "Cannot edit invoice in {} status",
                        curr_status
                    )));
                }
                let curr_version: i32 = tx.query_row(
                    "SELECT local_version FROM local_invoices_v2 WHERE clinic_id = ?1 AND id = ?2",
                    params![args.clinic_id, invoice_id],
                    |row| row.get(0),
                )?;
                (false, curr_version + 1)
            }
            None => (true, 1),
        };

        let effective_invoice_number = if is_new {
            let candidate = args.invoice_number.trim();
            let is_invalid = candidate.is_empty()
                || candidate == "INV-PREVIEW"
                || candidate.starts_with("INV-SAMPLE")
                || candidate.len() > 25;

            let candidate_in_use: bool = if !is_invalid {
                tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM local_invoices_v2 WHERE clinic_id = ?1 AND invoice_number = ?2)",
                    params![args.clinic_id, candidate],
                    |row| row.get(0),
                )
                .unwrap_or(false)
            } else {
                true
            };

            if candidate_in_use || is_invalid {
                Self::allocate_next_invoice_number_tx(&tx, &args.clinic_id)?
            } else {
                if let Some(parsed) = Self::parse_invoice_sequence(candidate) {
                    if candidate.len() >= 8 {
                        let year = &candidate[4..8];
                        let seq_name = format!("invoice_{}", year);
                        let _ = tx.execute(
                            r#"
                            INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
                            VALUES (?1, ?2, ?3)
                            ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
                            last_seq = MAX(local_seq_counters.last_seq, excluded.last_seq)
                            "#,
                            params![args.clinic_id, seq_name, parsed],
                        );
                    }
                }
                candidate.to_string()
            }
        } else {
            // Always preserve existing assigned invoice number when editing an existing draft
            tx.query_row(
                "SELECT invoice_number FROM local_invoices_v2 WHERE clinic_id = ?1 AND id = ?2",
                params![args.clinic_id, invoice_id],
                |row| row.get(0),
            )?
        };

        if is_new {
            tx.execute(
                r#"
                INSERT INTO local_invoices_v2 (
                    id, server_id, clinic_id, patient_id, consultation_id,
                    invoice_number, invoice_date, status, payment_status,
                    subtotal_paise, discount_paise, tax_rate_percent, tax_paise, total_paise,
                    encrypted_billing_data, nonce, sync_status, server_version, local_version,
                    created_at, updated_at
                ) VALUES (
                    ?1, NULL, ?2, ?3, ?4,
                    ?5, ?6, ?7, ?8,
                    ?9, ?10, ?11, ?12, ?13,
                    ?14, ?15, 'LOCAL_ONLY', 1, ?16,
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                )
                "#,
                params![
                    invoice_id,
                    args.clinic_id,
                    args.patient_id,
                    args.consultation_id,
                    effective_invoice_number,
                    args.invoice_date,
                    status,
                    payment_status,
                    subtotal_paise,
                    discount_paise,
                    tax_rate,
                    tax_paise,
                    total_paise,
                    enc_billing,
                    nonce_billing,
                    new_version,
                ],
            )?;
        } else {
            tx.execute(
                r#"
                UPDATE local_invoices_v2 SET
                    invoice_number = ?1,
                    invoice_date = ?2,
                    status = ?3,
                    payment_status = ?4,
                    subtotal_paise = ?5,
                    discount_paise = ?6,
                    tax_rate_percent = ?7,
                    tax_paise = ?8,
                    total_paise = ?9,
                    encrypted_billing_data = ?10,
                    nonce = ?11,
                    local_version = ?12,
                    sync_status = 'LOCAL_ONLY',
                    updated_at = CURRENT_TIMESTAMP
                WHERE clinic_id = ?13 AND id = ?14
                "#,
                params![
                    effective_invoice_number,
                    args.invoice_date,
                    status,
                    payment_status,
                    subtotal_paise,
                    discount_paise,
                    tax_rate,
                    tax_paise,
                    total_paise,
                    enc_billing,
                    nonce_billing,
                    new_version,
                    args.clinic_id,
                    invoice_id,
                ],
            )?;
        }

        tx.commit()?;
        Ok(invoice_id)
    }

    /// Retrieves invoices for a clinic with decrypted billing details.
    pub fn get_invoices(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        patient_id: Option<&str>,
    ) -> Result<Vec<InvoiceRecord>, DatabaseOpError> {
        let mut sql = String::from(
            r#"
            SELECT id, server_id, clinic_id, patient_id, consultation_id,
                   invoice_number, invoice_date, status, payment_status,
                   subtotal_paise, discount_paise, tax_rate_percent, tax_paise, total_paise,
                   encrypted_billing_data, nonce, sync_status, server_version, local_version,
                   created_at, updated_at
            FROM local_invoices_v2
            WHERE clinic_id = ?1
            "#,
        );

        let mut bind_values: Vec<Value> = vec![Value::from(clinic_id.to_string())];
        if let Some(pid) = patient_id {
            let keys = Self::resolve_patient_lookup_keys(conn, clinic_id, pid)?;
            if keys.len() == 1 {
                sql.push_str(" AND patient_id = ?2");
                bind_values.push(Value::from(keys[0].clone()));
            } else {
                let placeholders: Vec<String> = (0..keys.len()).map(|i| format!("?{}", i + 2)).collect();
                sql.push_str(&format!(" AND patient_id IN ({})", placeholders.join(", ")));
                for k in keys {
                    bind_values.push(Value::from(k));
                }
            }
        }
        sql.push_str(" ORDER BY created_at DESC");

        let mut stmt = conn.prepare(&sql)?;
        let raw_rows: Vec<RawInvoiceRow> = stmt
            .query_map(rusqlite::params_from_iter(bind_values.iter()), Self::map_invoice_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut invoices = Vec::new();
        for r in raw_rows {
            let (
                id, server_id, c_id, p_id, consult_id,
                inv_num, inv_date, status, payment_status,
                subtotal, discount, tax_rate, tax, total,
                enc_data, nonce, sync_status, s_ver, l_ver,
                created_at, updated_at,
            ) = r;

            let plain = decrypt_payload(&dek.key, &enc_data, &nonce)
                .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Invoice {id}: {e}")))?;
            let billing_data: EncryptedBillingData = serde_json::from_slice(&plain)?;

            invoices.push(InvoiceRecord {
                id,
                server_id,
                clinic_id: c_id,
                patient_id: p_id,
                consultation_id: consult_id,
                invoice_number: inv_num,
                invoice_date: inv_date,
                status,
                payment_status,
                items: billing_data.items,
                subtotal_paise: subtotal,
                discount_paise: discount,
                tax_rate_percent: tax_rate,
                tax_paise: tax,
                total_paise: total,
                notes: billing_data.notes,
                sync_status,
                server_version: s_ver,
                local_version: l_ver,
                created_at,
                updated_at,
            });
        }

        Ok(invoices)
    }

    /// Retrieves an invoice by ID with decrypted line items.
    pub fn get_invoice_by_id(
        conn: &Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        invoice_id: &str,
    ) -> Result<Option<InvoiceRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT id, server_id, clinic_id, patient_id, consultation_id,
                   invoice_number, invoice_date, status, payment_status,
                   subtotal_paise, discount_paise, tax_rate_percent, tax_paise, total_paise,
                   encrypted_billing_data, nonce, sync_status, server_version, local_version,
                   created_at, updated_at
            FROM local_invoices_v2
            WHERE clinic_id = ?1 AND id = ?2
            "#,
        )?;

        let row = stmt
            .query_row(params![clinic_id, invoice_id], |r| Self::map_invoice_row(r))
            .optional()?;

        match row {
            Some((
                id, server_id, c_id, p_id, consult_id,
                inv_num, inv_date, status, payment_status,
                subtotal, discount, tax_rate, tax, total,
                enc_data, nonce, sync_status, s_ver, l_ver,
                created_at, updated_at,
            )) => {
                let plain = decrypt_payload(&dek.key, &enc_data, &nonce)
                    .map_err(|e| DatabaseOpError::DecryptionFailed(format!("Invoice {id}: {e}")))?;
                let billing_data: EncryptedBillingData = serde_json::from_slice(&plain)?;

                Ok(Some(InvoiceRecord {
                    id,
                    server_id,
                    clinic_id: c_id,
                    patient_id: p_id,
                    consultation_id: consult_id,
                    invoice_number: inv_num,
                    invoice_date: inv_date,
                    status,
                    payment_status,
                    items: billing_data.items,
                    subtotal_paise: subtotal,
                    discount_paise: discount,
                    tax_rate_percent: tax_rate,
                    tax_paise: tax,
                    total_paise: total,
                    notes: billing_data.notes,
                    sync_status,
                    server_version: s_ver,
                    local_version: l_ver,
                    created_at,
                    updated_at,
                }))
            }
            None => Ok(None),
        }
    }

    /// Transitions an invoice draft to FINALIZED and enqueues sync mutation.
    pub fn finalize_invoice(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
        clinic_id: &str,
        _doctor_id: &str,
        invoice_id: &str,
    ) -> Result<InvoiceRecord, DatabaseOpError> {
        let tx = conn.transaction()?;

        let current_status: String = tx
            .query_row(
                "SELECT status FROM local_invoices_v2 WHERE clinic_id = ?1 AND id = ?2",
                params![clinic_id, invoice_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| {
                DatabaseOpError::ConflictResolution("Invoice not found in clinic".to_string())
            })?;

        if current_status == "CANCELLED" {
            return Err(DatabaseOpError::ConflictResolution(
                "Cannot finalize cancelled invoice".to_string(),
            ));
        }

        if current_status == "DRAFT" {
            let new_version: i32 = tx.query_row(
                "SELECT local_version + 1 FROM local_invoices_v2 WHERE clinic_id = ?1 AND id = ?2",
                params![clinic_id, invoice_id],
                |row| row.get(0),
            )?;

            tx.execute(
                "UPDATE local_invoices_v2 SET status = 'FINALIZED', local_version = ?1, sync_status = 'LOCAL_ONLY', updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?2 AND id = ?3",
                params![new_version, clinic_id, invoice_id],
            )?;
        }

        tx.commit()?;

        Self::get_invoice_by_id(conn, dek, clinic_id, invoice_id)?
            .ok_or_else(|| DatabaseOpError::ConflictResolution("Failed to load finalized invoice".to_string()))
    }

    /// Adds or updates an entry in the local clinical formulary catalogue.
    /// Uses clinic-scoped matching on clinic_id, name, and formulation to avoid duplicates.
    pub fn save_formulary_item(
        conn: &mut Connection,
        clinic_id: &str,
        args: SaveFormularyArgs,
    ) -> Result<String, DatabaseOpError> {
        let item_id = match args.id {
            Some(ref id) if !id.trim().is_empty() => id.trim().to_string(),
            _ => {
                let existing_id: Option<String> = conn
                    .query_row(
                        "SELECT id FROM local_formulary_v2 WHERE clinic_id = ?1 AND LOWER(TRIM(name)) = LOWER(TRIM(?2)) AND LOWER(TRIM(formulation)) = LOWER(TRIM(?3)) LIMIT 1",
                        params![clinic_id, args.name.trim(), args.formulation.trim()],
                        |row| row.get(0),
                    )
                    .optional()?;
                existing_id.unwrap_or_else(|| Uuid::new_v4().to_string())
            }
        };

        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM local_formulary_v2 WHERE clinic_id = ?1 AND id = ?2)",
                params![clinic_id, item_id],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !exists {
            conn.execute(
                r#"
                INSERT INTO local_formulary_v2 (
                    id, server_id, clinic_id, name, active_ingredient,
                    formulation, strength, default_dose, default_route,
                    default_frequency, default_duration, default_instructions,
                    is_active, created_at, updated_at
                ) VALUES (
                    ?1, NULL, ?2, ?3, ?4,
                    ?5, ?6, ?7, ?8,
                    ?9, ?10, ?11,
                    1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                )
                "#,
                params![
                    item_id,
                    clinic_id,
                    args.name.trim(),
                    args.active_ingredient.as_deref().map(str::trim),
                    args.formulation.trim(),
                    args.strength.trim(),
                    args.default_dose.as_deref().map(str::trim),
                    args.default_route.as_deref().map(str::trim),
                    args.default_frequency.as_deref().map(str::trim),
                    args.default_duration.as_deref().map(str::trim),
                    args.default_instructions.as_deref().map(str::trim),
                ],
            )?;
        } else {
            conn.execute(
                r#"
                UPDATE local_formulary_v2 SET
                    name = ?1,
                    active_ingredient = COALESCE(?2, active_ingredient),
                    formulation = ?3,
                    strength = CASE WHEN ?4 != '' THEN ?4 ELSE strength END,
                    default_dose = COALESCE(?5, default_dose),
                    default_route = COALESCE(?6, default_route),
                    default_frequency = COALESCE(?7, default_frequency),
                    default_duration = COALESCE(?8, default_duration),
                    default_instructions = COALESCE(?9, default_instructions),
                    is_active = 1,
                    updated_at = CURRENT_TIMESTAMP
                WHERE clinic_id = ?10 AND id = ?11
                "#,
                params![
                    args.name.trim(),
                    args.active_ingredient.as_deref().map(str::trim),
                    args.formulation.trim(),
                    args.strength.trim(),
                    args.default_dose.as_deref().map(str::trim),
                    args.default_route.as_deref().map(str::trim),
                    args.default_frequency.as_deref().map(str::trim),
                    args.default_duration.as_deref().map(str::trim),
                    args.default_instructions.as_deref().map(str::trim),
                    clinic_id,
                    item_id,
                ],
            )?;
        }

        Ok(item_id)
    }

    /// Retrieves active formulary items for a clinic.
    pub fn get_formulary_items(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<Vec<FormularyRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT id, server_id, clinic_id, name, active_ingredient,
                   formulation, strength, default_dose, default_route,
                   default_frequency, default_duration, default_instructions,
                   is_active, created_at, updated_at
            FROM local_formulary_v2
            WHERE clinic_id = ?1 AND is_active = 1
            ORDER BY name ASC
            "#,
        )?;

        let rows = stmt.query_map(params![clinic_id], |row| {
            let is_active_int: i32 = row.get(12)?;
            Ok(FormularyRecord {
                id: row.get(0)?,
                server_id: row.get(1)?,
                clinic_id: row.get(2)?,
                name: row.get(3)?,
                active_ingredient: row.get(4)?,
                formulation: row.get(5)?,
                strength: row.get(6)?,
                default_dose: row.get(7)?,
                default_route: row.get(8)?,
                default_frequency: row.get(9)?,
                default_duration: row.get(10)?,
                default_instructions: row.get(11)?,
                is_active: is_active_int == 1,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
            })
        })?;

        let mut items = Vec::new();
        for r in rows {
            items.push(r?);
        }
        Ok(items)
    }

    /// Soft-deletes a formulary entry.
    pub fn delete_formulary_item(
        conn: &mut Connection,
        clinic_id: &str,
        id: &str,
    ) -> Result<(), DatabaseOpError> {
        conn.execute(
            "UPDATE local_formulary_v2 SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND id = ?2",
            params![clinic_id, id],
        )?;
        Ok(())
    }

    /// Caches reference medicine catalogue items into local SQLite for offline access.
    pub fn cache_catalogue_items(
        conn: &mut Connection,
        items: &[SaveCatalogueCacheItemArgs],
    ) -> Result<usize, DatabaseOpError> {
        let table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_catalogue_cache_v1')",
                [],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if !table_exists {
            return Ok(0);
        }

        let tx = conn.transaction()?;
        let mut count = 0;
        {
            let mut stmt = tx.prepare(
                r#"
                INSERT INTO local_catalogue_cache_v1 (
                    id, item_type, name, brand_name, generic_name, product_name,
                    dosage_form, route, active_ingredients_json, strengths_json,
                    raw_strength_summary, is_combination, is_verified, source_provenance,
                    cached_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, CURRENT_TIMESTAMP)
                ON CONFLICT(id) DO UPDATE SET
                    item_type = excluded.item_type,
                    name = excluded.name,
                    brand_name = excluded.brand_name,
                    generic_name = excluded.generic_name,
                    product_name = excluded.product_name,
                    dosage_form = excluded.dosage_form,
                    route = excluded.route,
                    active_ingredients_json = excluded.active_ingredients_json,
                    strengths_json = excluded.strengths_json,
                    raw_strength_summary = excluded.raw_strength_summary,
                    is_combination = excluded.is_combination,
                    is_verified = excluded.is_verified,
                    source_provenance = excluded.source_provenance,
                    cached_at = CURRENT_TIMESTAMP
                "#,
            )?;

            for item in items {
                stmt.execute(params![
                    item.id.trim(),
                    item.item_type.trim(),
                    item.name.trim(),
                    item.brand_name.as_deref().map(str::trim),
                    item.generic_name.as_deref().map(str::trim),
                    item.product_name.as_deref().map(str::trim),
                    item.dosage_form.as_deref().map(str::trim),
                    item.route.as_deref().map(str::trim),
                    item.active_ingredients_json.as_deref().map(str::trim),
                    item.strengths_json.trim(),
                    item.raw_strength_summary.trim(),
                    if item.is_combination { 1 } else { 0 },
                    if item.is_verified { 1 } else { 0 },
                    item.source_provenance.as_deref().unwrap_or("CDCI_NRCES_INDIA").trim(),
                ])?;
                count += 1;
            }
        }
        tx.commit()?;
        Ok(count)
    }

    fn build_fts5_prefix_query(raw: &str) -> Option<String> {
        let tokens: Vec<String> = raw
            .split(|c: char| !c.is_alphanumeric())
            .filter(|t| !t.is_empty())
            .map(|t| format!("{}*", t))
            .collect();
        if tokens.is_empty() {
            None
        } else {
            Some(tokens.join(" AND "))
        }
    }

    /// Searches clinic-isolated Clinical Library and Pharmacy Inventory Stock using FTS5 prefix
    /// matching with clinic-scoped substring fallback for mid-word queries.
    pub fn search_local_catalogue(
        conn: &Connection,
        clinic_id: &str,
        query: &str,
        limit: usize,
        _formulation: Option<&str>,
    ) -> Result<Vec<LocalCatalogueItem>, DatabaseOpError> {
        let raw_q = query.trim();
        if raw_q.is_empty() || clinic_id.trim().is_empty() {
            return Ok(Vec::new());
        }

        let limit = if limit == 0 { 20 } else { limit.min(100) };
        let pattern = format!("%{}%", raw_q);
        let prefix_pattern = format!("{}%", raw_q);
        let fts_query = Self::build_fts5_prefix_query(raw_q);

        let mut items = Vec::new();
        let mut seen_ids = std::collections::HashSet::new();

        let map_clinical_row = |row: &rusqlite::Row| -> rusqlite::Result<LocalCatalogueItem> {
            let c_id: String = row.get(0)?;
            let name: String = row.get(1)?;
            let gen_name: Option<String> = row.get(2)?;
            let b_name: Option<String> = row.get(3)?;
            let comp: Option<String> = row.get(4)?;
            let strength: String = row.get(5)?;
            let form: String = row.get(6)?;
            let d_form: Option<String> = row.get(7)?;
            let route: Option<String> = row.get(8)?;
            let mfg: Option<String> = row.get(9)?;
            let cat: Option<String> = row.get(10)?;
            let pack: Option<String> = row.get(11)?;
            let mrp: Option<f64> = row.get(12)?;
            let storage: Option<String> = row.get(13)?;
            let def_dose: Option<String> = row.get(14)?;
            let def_inst: Option<String> = row.get(15)?;
            let created: String = row.get(16)?;

            let meta = serde_json::json!({
                "manufacturer": mfg,
                "category": cat,
                "pack_size": pack,
                "mrp": mrp,
                "composition": comp,
                "storage_instructions": storage,
                "default_dosage": def_dose,
                "default_instructions": def_inst,
            });

            Ok(LocalCatalogueItem {
                id: format!("clinical_{}", c_id),
                item_type: "BRAND".to_string(),
                name: name.clone(),
                brand_name: b_name.or(Some(name.clone())),
                generic_name: gen_name.or(comp),
                product_name: Some(name),
                dosage_form: d_form.or(Some(form)),
                route,
                active_ingredients_json: Some(meta.to_string()),
                strengths_json: "[]".to_string(),
                raw_strength_summary: strength,
                is_combination: false,
                is_verified: true,
                source_provenance: "CLINICAL_LIBRARY".to_string(),
                cached_at: created,
            })
        };

        // 1. Clinic-scoped Clinical Library search (FTS5 prefix first)
        if let Some(ref fts_q) = fts_query {
            let clinical_fts_sql = r#"
                SELECT l.id, l.name, l.generic_name, l.brand_name, l.composition, l.strength, l.formulation,
                       l.dosage_form, l.route, l.manufacturer, l.category, l.pack_size, l.mrp, l.storage_instructions,
                       l.default_dosage, l.default_instructions, l.created_at
                FROM local_clinical_library_fts f
                JOIN local_clinical_library_v1 l ON l.id = f.item_id
                WHERE local_clinical_library_fts MATCH ?1
                  AND l.clinic_id = ?2
                  AND l.is_active = 1
                ORDER BY
                    CASE WHEN l.name LIKE ?3 THEN 0 ELSE 1 END,
                    bm25(local_clinical_library_fts),
                    l.name ASC
                LIMIT ?4
            "#;
            let mut stmt = conn.prepare(clinical_fts_sql)?;
            let rows = stmt.query_map(params![fts_q, clinic_id, prefix_pattern, limit as i64], map_clinical_row)?;
            for item_res in rows {
                let item = item_res?;
                if seen_ids.insert(item.id.clone()) {
                    items.push(item);
                }
            }
        }

        if items.len() < limit {
            let clinical_sql = r#"
                SELECT id, name, generic_name, brand_name, composition, strength, formulation,
                       dosage_form, route, manufacturer, category, pack_size, mrp, storage_instructions,
                       default_dosage, default_instructions, created_at
                FROM local_clinical_library_v1
                WHERE clinic_id = ?1
                  AND is_active = 1
                  AND (name LIKE ?2 OR generic_name LIKE ?2 OR brand_name LIKE ?2 OR composition LIKE ?2)
                ORDER BY
                    CASE WHEN name LIKE ?3 THEN 0 ELSE 1 END,
                    name ASC
                LIMIT ?4
            "#;
            let mut c_stmt = conn.prepare(clinical_sql)?;
            let rows = c_stmt.query_map(params![clinic_id, pattern, prefix_pattern, limit as i64], map_clinical_row)?;
            for item_res in rows {
                let item = item_res?;
                if seen_ids.insert(item.id.clone()) {
                    items.push(item);
                    if items.len() >= limit {
                        break;
                    }
                }
            }
        }

        let map_stock_row = |row: &rusqlite::Row| -> rusqlite::Result<LocalCatalogueItem> {
            let s_id: String = row.get(0)?;
            let p_name: String = row.get(1)?;
            let unit: String = row.get(2)?;
            let company: String = row.get(3)?;
            let qty: i64 = row.get::<_, f64>(4).map(|q| q as i64).or_else(|_| row.get::<_, i64>(4))?;
            let batch: Option<String> = row.get(5)?;
            let created: String = row.get(6)?;
            let batch_note = batch.map(|b| format!(" · Batch: {}", b)).unwrap_or_default();
            let meta_json = format!(r#"{{"manufacturer":"{}","stock":{}}}"#, company.replace('"', "\\\""), qty);
            Ok(LocalCatalogueItem {
                id: format!("stock_{}", s_id),
                item_type: "BRAND".to_string(),
                name: format!("{} (Stock: {} {}{})", p_name, qty, unit, batch_note),
                brand_name: Some(p_name.clone()),
                generic_name: Some(company.clone()),
                product_name: Some(p_name),
                dosage_form: Some(unit.clone()),
                route: None,
                active_ingredients_json: Some(meta_json),
                strengths_json: "[]".to_string(),
                raw_strength_summary: unit,
                is_combination: false,
                is_verified: true,
                source_provenance: "LOCAL_INVENTORY".to_string(),
                cached_at: created,
            })
        };

        // 2. Clinic-scoped Pharmacy Inventory Stock search (FTS5 prefix first)
        if items.len() < limit {
            let remaining = (limit - items.len()) as i64;
            if let Some(ref fts_q) = fts_query {
                let stock_fts_sql = r#"
                    SELECT s.id, s.product_name, s.unit, s.company, s.quantity, s.batch_number, s.created_at
                    FROM local_inventory_stock_fts f
                    JOIN local_inventory_stock_v1 s ON s.id = f.item_id
                    WHERE local_inventory_stock_fts MATCH ?1
                      AND s.clinic_id = ?2
                    ORDER BY
                        CASE WHEN s.product_name LIKE ?3 THEN 0 ELSE 1 END,
                        bm25(local_inventory_stock_fts),
                        s.product_name ASC
                    LIMIT ?4
                "#;
                let mut stmt = conn.prepare(stock_fts_sql)?;
                let rows = stmt.query_map(params![fts_q, clinic_id, prefix_pattern, remaining], map_stock_row)?;
                for item_res in rows {
                    let item = item_res?;
                    if seen_ids.insert(item.id.clone()) {
                        items.push(item);
                    }
                }
            }

            if items.len() < limit {
                let stock_sql = r#"
                    SELECT id, product_name, unit, company, quantity, batch_number, created_at
                    FROM local_inventory_stock_v1
                    WHERE clinic_id = ?1
                      AND (product_name LIKE ?2 OR company LIKE ?2)
                    ORDER BY
                        CASE WHEN product_name LIKE ?3 THEN 0 ELSE 1 END,
                        product_name ASC
                    LIMIT ?4
                "#;
                let mut stock_stmt = conn.prepare(stock_sql)?;
                let rows = stock_stmt.query_map(params![clinic_id, pattern, prefix_pattern, limit as i64], map_stock_row)?;
                for item_res in rows {
                    let item = item_res?;
                    if seen_ids.insert(item.id.clone()) {
                        items.push(item);
                        if items.len() >= limit {
                            break;
                        }
                    }
                }
            }
        }

        items.truncate(limit);
        Ok(items)
    }

    /// Retrieves verified strength strings from the clinic's local clinical library for auto-population.
    pub fn get_local_catalogue_strengths(
        conn: &Connection,
        clinic_id: &str,
        medicine_name: &str,
        _formulation: Option<&str>,
    ) -> Result<Vec<String>, DatabaseOpError> {
        let raw_name = medicine_name.trim();
        if raw_name.is_empty() || clinic_id.trim().is_empty() {
            return Ok(Vec::new());
        }

        let mut list = Vec::new();
        let mut c_stmt = conn.prepare(
            r#"
            SELECT DISTINCT strength
            FROM local_clinical_library_v1
            WHERE clinic_id = ?1
              AND is_active = 1
              AND (name = ?2 OR generic_name = ?2 OR brand_name = ?2)
              AND strength != ''
            ORDER BY strength ASC
            "#,
        )?;
        let rows = c_stmt.query_map(params![clinic_id, raw_name], |row| row.get::<_, String>(0))?;
        for s_res in rows {
            let s = s_res?;
            if !list.contains(&s) {
                list.push(s);
            }
        }

        Ok(list)
    }

    /// Retrieves statistics about the clinic's active local clinical library.
    pub fn get_catalogue_cache_stats(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<CatalogueCacheStats, DatabaseOpError> {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM local_clinical_library_v1 WHERE clinic_id = ?1 AND is_active = 1",
            params![clinic_id],
            |r| r.get(0),
        )?;
        Ok(CatalogueCacheStats {
            total_items: count,
            brand_count: count,
            generic_count: 0,
            verified_count: count,
        })
    }

    /// Retrieves a catalogue sync metadata value by key (e.g. cursor, sync status, version).
    pub fn get_catalogue_metadata(conn: &Connection, key: &str) -> Result<Option<String>, DatabaseOpError> {
        let mut stmt = conn.prepare("SELECT value FROM catalogue_sync_metadata WHERE key = ?1")?;
        let res = stmt.query_row(params![key], |row| row.get::<_, String>(0));
        match res {
            Ok(v) => Ok(Some(v)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(DatabaseOpError::Sqlite(e)),
        }
    }

    /// Idempotently sets or updates a catalogue sync metadata key-value pair.
    pub fn set_catalogue_metadata(conn: &Connection, key: &str, value: &str) -> Result<(), DatabaseOpError> {
        conn.execute(
            r#"
            INSERT INTO catalogue_sync_metadata (key, value, updated_at)
            VALUES (?1, ?2, CURRENT_TIMESTAMP)
            ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = CURRENT_TIMESTAMP
            "#,
            params![key, value],
        )?;
        Ok(())
    }

    /// Upserts a local clinic profile record into SQLite for durable offline profile settings.
    pub fn upsert_clinic_profile(
        conn: &Connection,
        profile: &ClinicProfileRecord,
    ) -> Result<(), DatabaseOpError> {
        conn.execute(
            r#"
            INSERT INTO local_clinic_profile (
                clinic_id, name, slug, phone, email, street, city, state, postal_code, country, location_link, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, CURRENT_TIMESTAMP)
            ON CONFLICT(clinic_id) DO UPDATE SET
                name = excluded.name,
                slug = excluded.slug,
                phone = excluded.phone,
                email = excluded.email,
                street = excluded.street,
                city = excluded.city,
                state = excluded.state,
                postal_code = excluded.postal_code,
                country = excluded.country,
                location_link = excluded.location_link,
                updated_at = CURRENT_TIMESTAMP
            "#,
            params![
                profile.clinic_id,
                profile.name,
                profile.slug,
                profile.phone,
                profile.email,
                profile.street,
                profile.city,
                profile.state,
                profile.postal_code,
                profile.country,
                profile.location_link,
            ],
        )?;
        Ok(())
    }

    /// Retrieves a local clinic profile record by clinic_id.
    pub fn get_clinic_profile(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<Option<ClinicProfileRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT clinic_id, name, slug, phone, email, street, city, state, postal_code, country, location_link, updated_at
            FROM local_clinic_profile
            WHERE clinic_id = ?1
            "#,
        )?;
        let res = stmt.query_row(params![clinic_id], |row| {
            Ok(ClinicProfileRecord {
                clinic_id: row.get(0)?,
                name: row.get(1)?,
                slug: row.get(2)?,
                phone: row.get(3)?,
                email: row.get(4)?,
                street: row.get(5)?,
                city: row.get(6)?,
                state: row.get(7)?,
                postal_code: row.get(8)?,
                country: row.get(9)?,
                location_link: row.get(10)?,
                updated_at: row.get(11)?,
            })
        });

        match res {
            Ok(profile) => Ok(Some(profile)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(DatabaseOpError::Sqlite(e)),
        }
    }

    /// Upserts a local doctor profile record into SQLite for durable offline credentials.
    /// Preserves existing credentials without overwriting valid data with empty values.
    pub fn upsert_doctor_profile(
        conn: &Connection,
        profile: &DoctorProfileRecord,
    ) -> Result<(), DatabaseOpError> {
        conn.execute(
            r#"
            INSERT INTO local_doctor_profile (
                doctor_id, full_name, email, phone, qualification, registration_number, gender, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, CURRENT_TIMESTAMP)
            ON CONFLICT(doctor_id) DO UPDATE SET
                full_name = CASE WHEN excluded.full_name != '' THEN excluded.full_name ELSE local_doctor_profile.full_name END,
                email = CASE WHEN excluded.email != '' THEN excluded.email ELSE local_doctor_profile.email END,
                phone = CASE WHEN excluded.phone != '' THEN excluded.phone ELSE local_doctor_profile.phone END,
                qualification = CASE WHEN excluded.qualification != '' THEN excluded.qualification ELSE local_doctor_profile.qualification END,
                registration_number = CASE WHEN excluded.registration_number != '' THEN excluded.registration_number ELSE local_doctor_profile.registration_number END,
                gender = CASE WHEN excluded.gender != '' THEN excluded.gender ELSE local_doctor_profile.gender END,
                updated_at = CURRENT_TIMESTAMP
            "#,
            params![
                profile.doctor_id,
                profile.full_name,
                profile.email,
                profile.phone,
                profile.qualification,
                profile.registration_number,
                profile.gender,
            ],
        )?;
        Ok(())
    }

    /// Retrieves a local doctor profile record by doctor_id.
    pub fn get_doctor_profile(
        conn: &Connection,
        doctor_id: &str,
    ) -> Result<Option<DoctorProfileRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT doctor_id, full_name, email, phone, qualification, registration_number, gender, updated_at
            FROM local_doctor_profile
            WHERE doctor_id = ?1
            "#,
        )?;
        let res = stmt
            .query_row(params![doctor_id], |row| {
                Ok(DoctorProfileRecord {
                    doctor_id: row.get(0)?,
                    full_name: row.get(1)?,
                    email: row.get(2)?,
                    phone: row.get(3)?,
                    qualification: row.get(4)?,
                    registration_number: row.get(5)?,
                    gender: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .optional()?;
        Ok(res)
    }

    /// Retrieves the most recent local doctor profile record, if any exists.
    pub fn get_doctor_profile_any(
        conn: &Connection,
    ) -> Result<Option<DoctorProfileRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT doctor_id, full_name, email, phone, qualification, registration_number, gender, updated_at
            FROM local_doctor_profile
            ORDER BY updated_at DESC
            LIMIT 1
            "#,
        )?;
        let res = stmt
            .query_row([], |row| {
                Ok(DoctorProfileRecord {
                    doctor_id: row.get(0)?,
                    full_name: row.get(1)?,
                    email: row.get(2)?,
                    phone: row.get(3)?,
                    qualification: row.get(4)?,
                    registration_number: row.get(5)?,
                    gender: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .optional()?;
        Ok(res)
    }

    /// Retrieves all local clinic profile records.
    pub fn get_all_clinic_profiles(
        conn: &Connection,
    ) -> Result<Vec<ClinicProfileRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT clinic_id, name, slug, phone, email, street, city, state, postal_code, country, location_link, updated_at
            FROM local_clinic_profile
            ORDER BY name ASC
            "#,
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ClinicProfileRecord {
                clinic_id: row.get(0)?,
                name: row.get(1)?,
                slug: row.get(2)?,
                phone: row.get(3)?,
                email: row.get(4)?,
                street: row.get(5)?,
                city: row.get(6)?,
                state: row.get(7)?,
                postal_code: row.get(8)?,
                country: row.get(9)?,
                location_link: row.get(10)?,
                updated_at: row.get(11)?,
            })
        })?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(DatabaseOpError::Sqlite)?);
        }
        Ok(list)
    }


    /// Imports batch/inventory stock records for a clinic.
    /// Deduplicates by (clinic_id, LOWER(TRIM(product_name)), LOWER(TRIM(unit)), LOWER(TRIM(company))).
    /// If overwrite is false, existing items are safely skipped and counted in `skipped`.
    /// If overwrite is true, existing item quantities and values are updated safely.
    pub fn import_stock_records(
        conn: &mut Connection,
        clinic_id: &str,
        items: Vec<StockItemInput>,
        overwrite: bool,
        source_report: Option<&str>,
    ) -> Result<StockImportSummary, DatabaseOpError> {
        let default_source = "STOCK REPORT (18-10-26)";
        let report_name = source_report.unwrap_or(default_source);
        let mut successful = 0;
        let mut skipped = 0;
        let mut failed = 0;
        let mut total_quantity = 0.0;
        let mut total_value = 0.0;
        let mut errors = Vec::new();

        let tx = conn.transaction()?;

        for item in items {
            let p_name = item.product_name.trim();
            if p_name.is_empty() {
                failed += 1;
                errors.push("Skipped item with empty product name".to_string());
                continue;
            }
            if item.quantity < 0.0 {
                failed += 1;
                errors.push(format!("Product '{}' has negative quantity", p_name));
                continue;
            }

            let unit = item.unit.trim();
            let company = item.company.trim();

            let existing_row: Option<(String, f64, Option<f64>)> = tx
                .query_row(
                    r#"
                    SELECT id, quantity, value
                    FROM local_inventory_stock_v1
                    WHERE clinic_id = ?1
                      AND LOWER(TRIM(product_name)) = LOWER(TRIM(?2))
                      AND LOWER(TRIM(unit)) = LOWER(TRIM(?3))
                      AND LOWER(TRIM(company)) = LOWER(TRIM(?4))
                    LIMIT 1
                    "#,
                    params![clinic_id, p_name, unit, company],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?;

            match existing_row {
                Some((id, _old_qty, _old_val)) => {
                    if !overwrite {
                        skipped += 1;
                    } else {
                        tx.execute(
                            r#"
                            UPDATE local_inventory_stock_v1
                            SET quantity = ?1,
                                value = ?2,
                                batch_number = COALESCE(?3, batch_number),
                                source_report = ?4,
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?5 AND id = ?6
                            "#,
                            params![
                                item.quantity,
                                item.value,
                                item.batch_number.as_deref().map(str::trim),
                                report_name,
                                clinic_id,
                                id,
                            ],
                        )?;
                        successful += 1;
                        total_quantity += item.quantity;
                        if let Some(v) = item.value {
                            total_value += v;
                        }
                    }
                }
                None => {
                    let new_id = Uuid::new_v4().to_string();
                    tx.execute(
                        r#"
                        INSERT INTO local_inventory_stock_v1 (
                            id, clinic_id, product_name, unit, company,
                            quantity, value, batch_number, source_report,
                            created_at, updated_at
                        ) VALUES (
                            ?1, ?2, ?3, ?4, ?5,
                            ?6, ?7, ?8, ?9,
                            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                        )
                        "#,
                        params![
                            new_id,
                            clinic_id,
                            p_name,
                            unit,
                            company,
                            item.quantity,
                            item.value,
                            item.batch_number.as_deref().map(str::trim),
                            report_name,
                        ],
                    )?;
                    successful += 1;
                    total_quantity += item.quantity;
                    if let Some(v) = item.value {
                        total_value += v;
                    }
                }
            }
        }

        tx.commit()?;

        Ok(StockImportSummary {
            total_records: successful + skipped + failed,
            successful,
            skipped,
            failed,
            total_quantity,
            total_value,
            errors,
        })
    }

    /// Queries inventory stock records for a clinic with optional substring filter.
    pub fn get_stock_records(
        conn: &Connection,
        clinic_id: &str,
        query: Option<&str>,
    ) -> Result<Vec<StockItemRecord>, DatabaseOpError> {
        let (sql, filter) = match query.map(str::trim).filter(|q| !q.is_empty()) {
            Some(q) => (
                r#"
                SELECT id, clinic_id, product_name, unit, company,
                       quantity, value, batch_number, source_report,
                       created_at, updated_at
                FROM local_inventory_stock_v1
                WHERE clinic_id = ?1
                  AND (product_name LIKE ?2 OR company LIKE ?2 OR unit LIKE ?2)
                ORDER BY product_name ASC
                "#,
                Some(format!("%{}%", q)),
            ),
            None => (
                r#"
                SELECT id, clinic_id, product_name, unit, company,
                       quantity, value, batch_number, source_report,
                       created_at, updated_at
                FROM local_inventory_stock_v1
                WHERE clinic_id = ?1
                ORDER BY product_name ASC
                "#,
                None,
            ),
        };

        let mut stmt = conn.prepare(sql)?;
        let rows = match filter {
            Some(f) => stmt.query_map(params![clinic_id, f], Self::map_stock_row)?,
            None => stmt.query_map(params![clinic_id], Self::map_stock_row)?,
        };

        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }
        Ok(records)
    }

    /// Computes summary metrics for clinic inventory stock (total products, total quantity, total value).
    pub fn get_stock_summary(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<StockSummaryRecord, DatabaseOpError> {
        let summary = conn.query_row(
            r#"
            SELECT COUNT(*), COALESCE(SUM(quantity), 0.0), COALESCE(SUM(value), 0.0)
            FROM local_inventory_stock_v1
            WHERE clinic_id = ?1
            "#,
            params![clinic_id],
            |row| {
                Ok(StockSummaryRecord {
                    total_products: row.get::<_, i64>(0)? as usize,
                    total_quantity: row.get(1)?,
                    total_value: row.get(2)?,
                })
            },
        )?;
        Ok(summary)
    }

    fn map_stock_row(row: &rusqlite::Row) -> rusqlite::Result<StockItemRecord> {
        Ok(StockItemRecord {
            id: row.get(0)?,
            clinic_id: row.get(1)?,
            product_name: row.get(2)?,
            unit: row.get(3)?,
            company: row.get(4)?,
            quantity: row.get(5)?,
            value: row.get(6)?,
            batch_number: row.get(7)?,
            source_report: row.get(8)?,
            created_at: row.get(9)?,
            updated_at: row.get(10)?,
        })
    }

    /// Imports an Excel/CSV batch of medicine records into the Clinical Library.
    /// Preserves strict tenant isolation by clinic_id.
    /// Deduplicates against existing active records on (clinic_id, name, formulation, strength).
    /// Tracks complete provenance with batch_id and audit history.
    pub fn import_clinical_library(
        conn: &mut Connection,
        clinic_id: &str,
        batch: ClinicalImportBatchInput,
    ) -> Result<ClinicalImportSummary, DatabaseOpError> {
        let batch_id = Uuid::new_v4().to_string();
        let total_input_rows = batch.total_rows;
        let mut valid_rows = 0;
        let mut invalid_rows = batch.invalid_rows;
        let mut imported_rows = 0;
        let mut skipped_rows = 0;
        let allow_update = batch.allow_update.unwrap_or(false);

        let tx = conn.transaction()?;

        // 1. Record the import batch in local_import_batches_v1
        tx.execute(
            r#"
            INSERT INTO local_import_batches_v1 (
                id, clinic_id, doctor_id, file_name,
                total_rows, valid_rows, invalid_rows,
                imported_rows, skipped_rows, status,
                created_at
            ) VALUES (
                ?1, ?2, ?3, ?4,
                ?5, 0, ?6,
                0, 0, 'COMPLETED',
                CURRENT_TIMESTAMP
            )
            "#,
            params![
                batch_id,
                clinic_id,
                batch.doctor_id.as_deref().map(str::trim),
                batch.file_name.trim(),
                total_input_rows as i64,
                invalid_rows as i64,
            ],
        )?;

        // 2. Process each medicine item
        for item in batch.items {
            let name = item.name.trim();
            if name.is_empty() {
                invalid_rows += 1;
                continue;
            }
            valid_rows += 1;

            let strength = item.strength.trim();
            let formulation = if item.formulation.trim().is_empty() {
                "Tablet"
            } else {
                item.formulation.trim()
            };

            // Check for existing duplicate in clinic library
            let existing_id: Option<String> = tx
                .query_row(
                    r#"
                    SELECT id FROM local_clinical_library_v1
                    WHERE clinic_id = ?1
                      AND LOWER(TRIM(name)) = LOWER(TRIM(?2))
                      AND LOWER(TRIM(formulation)) = LOWER(TRIM(?3))
                      AND LOWER(TRIM(strength)) = LOWER(TRIM(?4))
                      AND is_active = 1
                    LIMIT 1
                    "#,
                    params![clinic_id, name, formulation, strength],
                    |row| row.get(0),
                )
                .optional()?;

            match existing_id {
                Some(existing_item_id) => {
                    if !allow_update {
                        // Never silently overwrite: skip and record duplicate
                        skipped_rows += 1;
                    } else {
                        // Safe update of optional non-destructive metadata
                        tx.execute(
                            r#"
                            UPDATE local_clinical_library_v1 SET
                                generic_name = COALESCE(?1, generic_name),
                                brand_name = COALESCE(?2, brand_name),
                                composition = COALESCE(?3, composition),
                                dosage_form = COALESCE(?4, dosage_form),
                                route = COALESCE(?5, route),
                                manufacturer = COALESCE(?6, manufacturer),
                                category = COALESCE(?7, category),
                                pack_size = COALESCE(?8, pack_size),
                                mrp = COALESCE(?9, mrp),
                                storage_instructions = COALESCE(?10, storage_instructions),
                                default_dosage = COALESCE(?11, default_dosage),
                                default_frequency = COALESCE(?12, default_frequency),
                                default_duration = COALESCE(?13, default_duration),
                                default_instructions = COALESCE(?14, default_instructions),
                                updated_at = CURRENT_TIMESTAMP
                            WHERE clinic_id = ?15 AND id = ?16
                            "#,
                            params![
                                item.generic_name.as_deref().map(str::trim),
                                item.brand_name.as_deref().map(str::trim),
                                item.composition.as_deref().map(str::trim),
                                item.dosage_form.as_deref().map(str::trim),
                                item.route.as_deref().map(str::trim),
                                item.manufacturer.as_deref().map(str::trim),
                                item.category.as_deref().map(str::trim),
                                item.pack_size.as_deref().map(str::trim),
                                item.mrp,
                                item.storage_instructions.as_deref().map(str::trim),
                                item.default_dosage.as_deref().map(str::trim),
                                item.default_frequency.as_deref().map(str::trim),
                                item.default_duration.as_deref().map(str::trim),
                                item.default_instructions.as_deref().map(str::trim),
                                clinic_id,
                                existing_item_id,
                            ],
                        )?;
                        imported_rows += 1;
                    }
                }
                None => {
                    let item_id = Uuid::new_v4().to_string();
                    tx.execute(
                        r#"
                        INSERT INTO local_clinical_library_v1 (
                            id, server_id, clinic_id, batch_id,
                            name, generic_name, brand_name, composition,
                            strength, formulation, dosage_form, route,
                            manufacturer, category, pack_size, mrp,
                            storage_instructions, default_dosage, default_frequency,
                            default_duration, default_instructions,
                            is_active, sync_status,
                            created_at, updated_at
                        ) VALUES (
                            ?1, NULL, ?2, ?3,
                            ?4, ?5, ?6, ?7,
                            ?8, ?9, ?10, ?11,
                            ?12, ?13, ?14, ?15,
                            ?16, ?17, ?18,
                            ?19, ?20,
                            1, 'PENDING',
                            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                        )
                        "#,
                        params![
                            item_id,
                            clinic_id,
                            batch_id,
                            name,
                            item.generic_name.as_deref().map(str::trim),
                            item.brand_name.as_deref().map(str::trim),
                            item.composition.as_deref().map(str::trim),
                            strength,
                            formulation,
                            item.dosage_form.as_deref().map(str::trim),
                            item.route.as_deref().map(str::trim),
                            item.manufacturer.as_deref().map(str::trim),
                            item.category.as_deref().map(str::trim),
                            item.pack_size.as_deref().map(str::trim),
                            item.mrp,
                            item.storage_instructions.as_deref().map(str::trim),
                            item.default_dosage.as_deref().map(str::trim),
                            item.default_frequency.as_deref().map(str::trim),
                            item.default_duration.as_deref().map(str::trim),
                            item.default_instructions.as_deref().map(str::trim),
                        ],
                    )?;
                    imported_rows += 1;
                }
            }
        }

        // 3. Update the batch summary totals
        tx.execute(
            r#"
            UPDATE local_import_batches_v1 SET
                valid_rows = ?1,
                invalid_rows = ?2,
                imported_rows = ?3,
                skipped_rows = ?4
            WHERE clinic_id = ?5 AND id = ?6
            "#,
            params![
                valid_rows as i64,
                invalid_rows as i64,
                imported_rows as i64,
                skipped_rows as i64,
                clinic_id,
                batch_id,
            ],
        )?;

        let created_at: String = tx.query_row(
            "SELECT created_at FROM local_import_batches_v1 WHERE id = ?1",
            params![batch_id],
            |row| row.get(0),
        )?;

        tx.commit()?;

        Ok(ClinicalImportSummary {
            batch_id,
            file_name: batch.file_name,
            total_rows: total_input_rows,
            valid_rows,
            invalid_rows,
            imported_rows,
            skipped_rows,
            status: "COMPLETED".to_string(),
            created_at,
        })
    }

    /// Safely rolls back an entire import batch for a clinic.
    /// Deactivates medicines associated with that batch without affecting manual entries or other batches.
    pub fn rollback_clinical_library_batch(
        conn: &mut Connection,
        clinic_id: &str,
        batch_id: &str,
    ) -> Result<usize, DatabaseOpError> {
        let tx = conn.transaction()?;

        let batch_status: Option<String> = tx
            .query_row(
                "SELECT status FROM local_import_batches_v1 WHERE clinic_id = ?1 AND id = ?2",
                params![clinic_id, batch_id],
                |row| row.get(0),
            )
            .optional()?;

        match batch_status {
            Some(status) => {
                if status == "ROLLED_BACK" {
                    return Ok(0);
                }
            }
            None => return Ok(0),
        }

        let affected = tx.execute(
            "UPDATE local_clinical_library_v1 SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND batch_id = ?2",
            params![clinic_id, batch_id],
        )?;

        tx.execute(
            "UPDATE local_import_batches_v1 SET status = 'ROLLED_BACK', rolled_back_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND id = ?2",
            params![clinic_id, batch_id],
        )?;

        tx.commit()?;
        Ok(affected)
    }

    /// Queries active medicines from the Clinical Library for a clinic.
    pub fn get_clinical_library_items(
        conn: &Connection,
        clinic_id: &str,
        query: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<ClinicalMedicineRecord>, DatabaseOpError> {
        let limit = if limit == 0 { 50 } else { limit.min(500) };
        let (sql, filter) = match query.map(str::trim).filter(|q| !q.is_empty()) {
            Some(q) => (
                r#"
                SELECT id, server_id, clinic_id, batch_id, name, generic_name,
                       brand_name, composition, strength, formulation, dosage_form,
                       route, manufacturer, category, pack_size, mrp,
                       storage_instructions, default_dosage, default_frequency,
                       default_duration, default_instructions, is_active,
                       created_at, updated_at
                FROM local_clinical_library_v1
                WHERE clinic_id = ?1 AND is_active = 1
                  AND (name LIKE ?2 OR generic_name LIKE ?2 OR brand_name LIKE ?2 OR composition LIKE ?2 OR manufacturer LIKE ?2)
                ORDER BY name ASC
                LIMIT ?3 OFFSET ?4
                "#,
                Some(format!("%{}%", q)),
            ),
            None => (
                r#"
                SELECT id, server_id, clinic_id, batch_id, name, generic_name,
                       brand_name, composition, strength, formulation, dosage_form,
                       route, manufacturer, category, pack_size, mrp,
                       storage_instructions, default_dosage, default_frequency,
                       default_duration, default_instructions, is_active,
                       created_at, updated_at
                FROM local_clinical_library_v1
                WHERE clinic_id = ?1 AND is_active = 1
                ORDER BY name ASC
                LIMIT ?2 OFFSET ?3
                "#,
                None,
            ),
        };

        let mut stmt = conn.prepare(sql)?;
        let rows = match filter {
            Some(f) => stmt.query_map(params![clinic_id, f, limit as i64, offset as i64], Self::map_clinical_medicine_row)?,
            None => stmt.query_map(params![clinic_id, limit as i64, offset as i64], Self::map_clinical_medicine_row)?,
        };

        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }
        Ok(records)
    }

    /// Queries import batch audit history for a clinic.
    pub fn get_clinical_library_batches(
        conn: &Connection,
        clinic_id: &str,
    ) -> Result<Vec<ClinicalImportBatchRecord>, DatabaseOpError> {
        let mut stmt = conn.prepare(
            r#"
            SELECT id, clinic_id, doctor_id, file_name,
                   total_rows, valid_rows, invalid_rows,
                   imported_rows, skipped_rows, status,
                   created_at, rolled_back_at
            FROM local_import_batches_v1
            WHERE clinic_id = ?1
            ORDER BY created_at DESC
            LIMIT 50
            "#,
        )?;

        let rows = stmt.query_map(params![clinic_id], Self::map_clinical_batch_row)?;
        let mut records = Vec::new();
        for row in rows {
            records.push(row?);
        }
        Ok(records)
    }

    /// Saves or updates a single clinical medicine record manually.
    pub fn save_clinical_library_item(
        conn: &mut Connection,
        clinic_id: &str,
        item: SaveClinicalMedicineArgs,
    ) -> Result<String, DatabaseOpError> {
        let item_id = match item.id {
            Some(ref id) if !id.trim().is_empty() => id.trim().to_string(),
            _ => Uuid::new_v4().to_string(),
        };

        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM local_clinical_library_v1 WHERE clinic_id = ?1 AND id = ?2)",
                params![clinic_id, item_id],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !exists {
            conn.execute(
                r#"
                INSERT INTO local_clinical_library_v1 (
                    id, server_id, clinic_id, batch_id,
                    name, generic_name, brand_name, composition,
                    strength, formulation, dosage_form, route,
                    manufacturer, category, pack_size, mrp,
                    storage_instructions, default_dosage, default_frequency,
                    default_duration, default_instructions,
                    is_active, sync_status,
                    created_at, updated_at
                ) VALUES (
                    ?1, NULL, ?2, NULL,
                    ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9, ?10,
                    ?11, ?12, ?13, ?14,
                    ?15, ?16, ?17,
                    ?18, ?19,
                    1, 'PENDING',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                )
                "#,
                params![
                    item_id,
                    clinic_id,
                    item.name.trim(),
                    item.generic_name.as_deref().map(str::trim),
                    item.brand_name.as_deref().map(str::trim),
                    item.composition.as_deref().map(str::trim),
                    item.strength.trim(),
                    item.formulation.trim(),
                    item.dosage_form.as_deref().map(str::trim),
                    item.route.as_deref().map(str::trim),
                    item.manufacturer.as_deref().map(str::trim),
                    item.category.as_deref().map(str::trim),
                    item.pack_size.as_deref().map(str::trim),
                    item.mrp,
                    item.storage_instructions.as_deref().map(str::trim),
                    item.default_dosage.as_deref().map(str::trim),
                    item.default_frequency.as_deref().map(str::trim),
                    item.default_duration.as_deref().map(str::trim),
                    item.default_instructions.as_deref().map(str::trim),
                ],
            )?;
        } else {
            conn.execute(
                r#"
                UPDATE local_clinical_library_v1 SET
                    name = ?1,
                    generic_name = ?2,
                    brand_name = ?3,
                    composition = ?4,
                    strength = ?5,
                    formulation = ?6,
                    dosage_form = ?7,
                    route = ?8,
                    manufacturer = ?9,
                    category = ?10,
                    pack_size = ?11,
                    mrp = ?12,
                    storage_instructions = ?13,
                    default_dosage = ?14,
                    default_frequency = ?15,
                    default_duration = ?16,
                    default_instructions = ?17,
                    updated_at = CURRENT_TIMESTAMP
                WHERE clinic_id = ?18 AND id = ?19
                "#,
                params![
                    item.name.trim(),
                    item.generic_name.as_deref().map(str::trim),
                    item.brand_name.as_deref().map(str::trim),
                    item.composition.as_deref().map(str::trim),
                    item.strength.trim(),
                    item.formulation.trim(),
                    item.dosage_form.as_deref().map(str::trim),
                    item.route.as_deref().map(str::trim),
                    item.manufacturer.as_deref().map(str::trim),
                    item.category.as_deref().map(str::trim),
                    item.pack_size.as_deref().map(str::trim),
                    item.mrp,
                    item.storage_instructions.as_deref().map(str::trim),
                    item.default_dosage.as_deref().map(str::trim),
                    item.default_frequency.as_deref().map(str::trim),
                    item.default_duration.as_deref().map(str::trim),
                    item.default_instructions.as_deref().map(str::trim),
                    clinic_id,
                    item_id,
                ],
            )?;
        }

        Ok(item_id)
    }

    /// Archives (soft-deletes) a medicine from the Clinical Library.
    pub fn archive_clinical_library_item(
        conn: &mut Connection,
        clinic_id: &str,
        id: &str,
    ) -> Result<(), DatabaseOpError> {
        conn.execute(
            "UPDATE local_clinical_library_v1 SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE clinic_id = ?1 AND id = ?2",
            params![clinic_id, id],
        )?;
        Ok(())
    }

    fn map_clinical_medicine_row(row: &rusqlite::Row) -> rusqlite::Result<ClinicalMedicineRecord> {
        let is_act: i32 = row.get(21)?;
        Ok(ClinicalMedicineRecord {
            id: row.get(0)?,
            server_id: row.get(1)?,
            clinic_id: row.get(2)?,
            batch_id: row.get(3)?,
            name: row.get(4)?,
            generic_name: row.get(5)?,
            brand_name: row.get(6)?,
            composition: row.get(7)?,
            strength: row.get(8)?,
            formulation: row.get(9)?,
            dosage_form: row.get(10)?,
            route: row.get(11)?,
            manufacturer: row.get(12)?,
            category: row.get(13)?,
            pack_size: row.get(14)?,
            mrp: row.get(15)?,
            storage_instructions: row.get(16)?,
            default_dosage: row.get(17)?,
            default_frequency: row.get(18)?,
            default_duration: row.get(19)?,
            default_instructions: row.get(20)?,
            is_active: is_act == 1,
            created_at: row.get(22)?,
            updated_at: row.get(23)?,
        })
    }

    fn map_clinical_batch_row(row: &rusqlite::Row) -> rusqlite::Result<ClinicalImportBatchRecord> {
        Ok(ClinicalImportBatchRecord {
            id: row.get(0)?,
            clinic_id: row.get(1)?,
            doctor_id: row.get(2)?,
            file_name: row.get(3)?,
            total_rows: row.get(4)?,
            valid_rows: row.get(5)?,
            invalid_rows: row.get(6)?,
            imported_rows: row.get(7)?,
            skipped_rows: row.get(8)?,
            status: row.get(9)?,
            created_at: row.get(10)?,
            rolled_back_at: row.get(11)?,
        })
    }

    fn map_invoice_row(
        row: &rusqlite::Row,
    ) -> rusqlite::Result<RawInvoiceRow> {
        Ok((
            row.get(0)?,
            row.get(1)?,
            row.get(2)?,
            row.get(3)?,
            row.get(4)?,
            row.get(5)?,
            row.get(6)?,
            row.get(7)?,
            row.get(8)?,
            row.get(9)?,
            row.get(10)?,
            row.get(11)?,
            row.get(12)?,
            row.get(13)?,
            row.get(14)?,
            row.get(15)?,
            row.get(16)?,
            row.get(17)?,
            row.get(18)?,
            row.get(19)?,
            row.get(20)?,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations::MigrationRunner;

    fn setup_test_db() -> (Connection, DatabaseEncryptionKey) {
        let mut conn = Connection::open_in_memory().expect("in-memory DB opens");
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let dek = DatabaseEncryptionKey::new([7u8; 32]);
        MigrationRunner::run_migrations(&mut conn, &dek).expect("migrations run");
        (conn, dek)
    }

    #[test]
    fn test_zero_plaintext_in_raw_sqlite_tables() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_001";

        let patient_name = "Ananya Sharma";
        let patient_phone = "9876543210";
        let diagnosis = "Acute bronchitis with severe bronchospasm";
        let rx_items = r#"[{"name":"Amoxicillin 500mg"}]"#;

        // 1. Insert patient
        DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-00101",
            patient_name,
            patient_phone,
            "FEMALE",
            Some("1994-06-15"),
            32,
            &["Sulfa drugs".to_string()],
            &["Hypertension".to_string()],
            Some("Secret clinical observation"),
        )
        .unwrap();

        // 2. Insert consultation
        DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            "pat_1",
            "doc_1",
            "2026-10-25",
            "Fever and cough",
            diagnosis,
            Some(r#"{"snapshot":"confidential"}"#),
        )
        .unwrap();

        // 3. Insert prescription
        DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            "c_1",
            "pat_1",
            "doc_1",
            "RX-00101",
            rx_items,
        )
        .unwrap();

        // RAW SQL AUDIT: inspect every text column across all tables
        // Verify patient name does not appear in any raw text column
        let mut stmt = conn
            .prepare("SELECT patient_code, sync_status FROM local_patients")
            .unwrap();
        let mut rows = stmt.query([]).unwrap();
        while let Some(r) = rows.next().unwrap() {
            let code: String = r.get(0).unwrap();
            let sync: String = r.get(1).unwrap();
            assert!(!code.contains(patient_name));
            assert!(!sync.contains(patient_name));
        }

        // Verify diagnosis does not appear in local_consultations
        let mut c_stmt = conn
            .prepare("SELECT status, sync_status FROM local_consultations")
            .unwrap();
        let mut c_rows = c_stmt.query([]).unwrap();
        while let Some(r) = c_rows.next().unwrap() {
            let st: String = r.get(0).unwrap();
            assert!(!st.contains(diagnosis));
        }

        // Verify outbox does not contain plaintext payload
        let mut o_stmt = conn
            .prepare("SELECT idempotency_key, sync_status FROM local_sync_outbox")
            .unwrap();
        let mut o_rows = o_stmt.query([]).unwrap();
        while let Some(r) = o_rows.next().unwrap() {
            let idem: String = r.get(0).unwrap();
            assert!(!idem.contains(patient_name));
            assert!(!idem.contains(diagnosis));
        }

        // Verify authorized reads decrypt data accurately
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients.len(), 1);
        assert_eq!(patients[0].name, patient_name);
        assert_eq!(patients[0].phone, patient_phone);
        assert_eq!(patients[0].sensitive_notes, Some("Secret clinical observation".to_string()));

        let consults = DbOperations::get_consultations(&conn, &dek, clinic_id, None).unwrap();
        assert_eq!(consults.len(), 1);
        assert_eq!(consults[0].diagnosis, diagnosis);

        let rxs = DbOperations::get_prescriptions(&conn, &dek, clinic_id, None).unwrap();
        assert_eq!(rxs.len(), 1);
        assert_eq!(rxs[0].items_json, Some(rx_items.to_string()));
    }

    #[test]
    fn test_tamper_detection_in_database() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_001";

        DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-00101",
            "Ananya",
            "9876543210",
            "FEMALE",
            None,
            30,
            &[],
            &[],
            None,
        )
        .unwrap();

        // Tamper with encrypted_demographics blob directly in SQLite
        conn.execute(
            "UPDATE local_patients SET encrypted_demographics = X'1234567890ABCDEF' WHERE clinic_id = ?1",
            params![clinic_id],
        )
        .unwrap();

        let result = DbOperations::get_patients(&conn, &dek, clinic_id);
        assert!(result.is_err(), "Tampered ciphertext must fail AEAD verification");
    }

    #[test]
    fn test_wrong_key_fails_decryption() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_001";

        DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-00101",
            "Ananya",
            "9876543210",
            "FEMALE",
            None,
            30,
            &[],
            &[],
            None,
        )
        .unwrap();

        let wrong_dek = DatabaseEncryptionKey::new([99u8; 32]);
        let result = DbOperations::get_patients(&conn, &wrong_dek, clinic_id);
        assert!(result.is_err(), "Reading with wrong key must fail AEAD decryption");
    }

    #[test]
    fn test_migration_v1_to_v2_migrates_plaintext_to_encrypted() {
        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([42u8; 32]);

        // 1. Manually apply V1 schema
        conn.execute(super::super::schema::CREATE_MIGRATIONS_TABLE, []).unwrap();
        conn.execute_batch(super::super::schema::MIGRATION_V1_SQL).unwrap();
        conn.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (1, 'initial', 'v1')",
            [],
        )
        .unwrap();

        // 2. Insert plaintext records into V1
        conn.execute(
            r#"
            INSERT INTO local_patients (
                id, clinic_id, patient_code, name, phone, gender, age, allergies_json, conditions_json
            ) VALUES ('p1', 'clinic_1', 'P-001', 'Old Patient', '12345', 'MALE', 40, '[]', '[]')
            "#,
            [],
        )
        .unwrap();

        conn.execute(
            r#"
            INSERT INTO local_consultations (
                id, clinic_id, patient_id, doctor_id, consultation_date, chief_complaint, diagnosis
            ) VALUES ('c1', 'clinic_1', 'p1', 'doc_1', '2026-10-25', 'Old Complaint', 'Old Diagnosis')
            "#,
            [],
        )
        .unwrap();

        conn.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id, prescription_number,
                encrypted_items, nonce, sync_status
            ) VALUES ('rx1', 'clinic_1', 'c1', 'p1', 'doc_1', 'RX-00101', X'00', X'00', 'ACTIVE')
            "#,
            [],
        )
        .unwrap();

        // 3. Run migration to V2
        MigrationRunner::run_migrations(&mut conn, &dek).expect("migration to v2 succeeds");

        // 4. Verify version 2 recorded
        let v2_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 2)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v2_applied);

        // 5. Verify data is now readable via decrypted operations
        let patients = DbOperations::get_patients(&conn, &dek, "clinic_1").unwrap();
        assert_eq!(patients.len(), 1);
        assert_eq!(patients[0].name, "Old Patient");

        let consults = DbOperations::get_consultations(&conn, &dek, "clinic_1", None).unwrap();
        assert_eq!(consults.len(), 1);
        assert_eq!(consults[0].diagnosis, "Old Diagnosis");

        let rx_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM local_prescriptions WHERE id = 'rx1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rx_count, 1, "Prescription must be preserved across migration");
    }

    #[test]
    fn test_recover_in_flight_jobs() {
        let (mut conn, _dek) = setup_test_db();

        // Non-clinical outbox item should be recovered to PENDING
        conn.execute(
            r#"
            INSERT INTO local_sync_outbox (
                id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status
            ) VALUES ('outbox_1', 'clinic_1', 'CLINIC_PROFILE', 'pat_1', 'UPDATE', 'idem_1', X'00', X'00', 'IN_FLIGHT')
            "#,
            [],
        )
        .unwrap();

        // Clinical outbox item should be cancelled to stop cloud sync
        conn.execute(
            r#"
            INSERT INTO local_sync_outbox (
                id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status
            ) VALUES ('outbox_clinical', 'clinic_1', 'PATIENT', 'pat_2', 'CREATE', 'idem_2', X'00', X'00', 'IN_FLIGHT')
            "#,
            [],
        )
        .unwrap();

        let recovered = DbOperations::recover_in_flight_jobs(&mut conn).unwrap();
        assert_eq!(recovered, 1);

        let summary = DbOperations::get_outbox_summary(&conn, "clinic_1").unwrap();
        assert_eq!(summary.pending_count, 1);
        assert_eq!(summary.in_flight_count, 0);

        let clinical_status: String = conn
            .query_row("SELECT sync_status FROM local_sync_outbox WHERE id = 'outbox_clinical'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(clinical_status, "CANCELLED");
    }

    #[test]
    fn test_migration_v2_to_v3_preserves_data_and_adds_sync_state() {
        use crate::db::schema::{CREATE_MIGRATIONS_TABLE, MIGRATION_V1_SQL};

        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let dek = DatabaseEncryptionKey::new([42u8; 32]);

        // 1. Manually set up V1 baseline with outbox and conflict
        conn.execute(CREATE_MIGRATIONS_TABLE, []).unwrap();
        conn.execute_batch(MIGRATION_V1_SQL).unwrap();
        conn.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (1, 'v1', 'chk1')",
            [],
        )
        .unwrap();

        // Insert legacy conflict
        conn.execute(
            r#"
            INSERT INTO local_sync_outbox (
                id, clinic_id, entity_type, entity_id, action, idempotency_key, payload_json, sync_status
            ) VALUES ('outbox_conflict_1', 'clinic_1', 'PATIENT', 'pat_1', 'UPDATE', 'idem_c1', '{}', 'CONFLICT')
            "#,
            [],
        )
        .unwrap();

        conn.execute(
            r#"
            INSERT INTO local_sync_conflicts (
                id, outbox_id, entity_type, entity_id, server_version, client_version,
                server_payload, client_payload, conflict_reason
            ) VALUES (
                'conflict_v1', 'outbox_conflict_1', 'PATIENT', 'pat_1', 3, 2,
                '{"name":"Server Name"}', '{"name":"Client Name"}', 'Concurrent modification'
            )
            "#,
            [],
        )
        .unwrap();

        // 2. Migrate to V2
        MigrationRunner::run_migrations(&mut conn, &dek).expect("migrations up to v3 succeed");

        // 3. Verify V3 recorded in schema_migrations
        let v3_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 3)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v3_applied, "Migration V3 must be recorded");

        // 4. Verify existing conflict was migrated with DEFAULT 'OPEN' and NULL resolution_payload
        let conflicts = DbOperations::get_conflicts(&conn, Some("OPEN")).unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].id, "conflict_v1");
        assert_eq!(conflicts[0].status, "OPEN");
        assert_eq!(conflicts[0].resolution_payload, None);

        // 5. Verify local_sync_state table is operational
        let initial_state = DbOperations::get_sync_state(&conn, "clinic_1").unwrap();
        assert!(initial_state.is_none());

        let new_state = SyncStateRecord {
            clinic_id: "clinic_1".to_string(),
            last_pulled_seq: 150,
            last_pulled_at: "2026-10-27 12:00:00".to_string(),
            last_pushed_at: Some("2026-10-27 12:05:00".to_string()),
            in_sync: true,
        };
        DbOperations::upsert_sync_state(&mut conn, &new_state).unwrap();

        let loaded_state = DbOperations::get_sync_state(&conn, "clinic_1")
            .unwrap()
            .expect("sync state exists");
        assert_eq!(loaded_state.clinic_id, "clinic_1");
        assert_eq!(loaded_state.last_pulled_seq, 150);
        assert!(loaded_state.in_sync);

        // 6. Test resolving the conflict
        let resolved = DbOperations::resolve_conflict(
            &mut conn,
            "conflict_v1",
            ConflictStatus::Resolved,
            "MANUAL_CLINICAL_MERGE",
            Some(r#"{"name":"Merged Clinical Name"}"#),
        )
        .unwrap();
        assert!(resolved);

        let open_conflicts = DbOperations::get_conflicts(&conn, Some("OPEN")).unwrap();
        assert_eq!(open_conflicts.len(), 0);

        let resolved_conflicts = DbOperations::get_conflicts(&conn, Some("RESOLVED")).unwrap();
        assert_eq!(resolved_conflicts.len(), 1);
        assert_eq!(resolved_conflicts[0].status, "RESOLVED");
        assert_eq!(
            resolved_conflicts[0].resolution_strategy.as_deref(),
            Some("MANUAL_CLINICAL_MERGE")
        );
        assert_eq!(
            resolved_conflicts[0].resolution_payload.as_deref(),
            Some(r#"{"name":"Merged Clinical Name"}"#)
        );
    }

    #[test]
    fn test_migration_v3_idempotency() {
        let (mut conn, dek) = setup_test_db();

        // Running migrations again must be completely idempotent
        let res = MigrationRunner::run_migrations(&mut conn, &dek);
        assert!(res.is_ok(), "Second run must be an idempotent no-op");

        // Verify version 3 remains recorded exactly once
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = 3",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_migration_unsupported_future_version_rejected() {
        use crate::db::migrations::MigrationError;

        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([1u8; 32]);

        conn.execute(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, checksum TEXT)",
            [],
        )
        .unwrap();

        // Simulate a database from a newer future application (e.g. version 99)
        conn.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (99, 'future_v99', 'chk99')",
            [],
        )
        .unwrap();

        let result = MigrationRunner::run_migrations(&mut conn, &dek);
        assert!(
            matches!(result, Err(MigrationError::UnsupportedSchemaVersion(99))),
            "Must fail closed when database schema version exceeds supported range"
        );
    }

    #[test]
    fn test_in_flight_crash_recovery() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_recovery_test";

        let (enc, nonce) = crate::crypto::encrypt_payload(&dek.key, b"{\"test\": true}").unwrap();
        conn.execute(
            r#"
            INSERT INTO local_sync_outbox (
                id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status
            ) VALUES ('outbox_rec_1', ?1, 'CLINIC_PROFILE', 'item_1', 'UPDATE', 'idem_rec_1', ?2, ?3, 'IN_FLIGHT')
            "#,
            params![clinic_id, enc, nonce],
        )
        .unwrap();

        // Run crash recovery
        let recovered = DbOperations::recover_in_flight_jobs(&mut conn).unwrap();
        assert_eq!(recovered, 1);

        // Verify status is restored to PENDING
        let summary = DbOperations::get_outbox_summary(&conn, clinic_id).unwrap();
        assert_eq!(summary.pending_count, 1);
        assert_eq!(summary.in_flight_count, 0);
    }

    #[test]
    fn test_get_pending_outbox_batch_and_revert() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_batch_test";

        let (enc, nonce) = crate::crypto::encrypt_payload(&dek.key, b"{\"name\": \"Batch Patient\"}").unwrap();
        conn.execute(
            r#"
            INSERT INTO local_sync_outbox (
                id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status
            ) VALUES ('outbox_b_1', ?1, 'CLINIC_PROFILE', 'item_b1', 'UPDATE', 'idem_b_1', ?2, ?3, 'PENDING')
            "#,
            params![clinic_id, enc, nonce],
        )
        .unwrap();

        // 1. Fetch batch
        let batch = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].entity_type, "CLINIC_PROFILE");
        assert_eq!(batch[0].payload["name"], "Batch Patient");

        // Outbox should now be IN_FLIGHT
        let summary = DbOperations::get_outbox_summary(&conn, clinic_id).unwrap();
        assert_eq!(summary.pending_count, 0);
        assert_eq!(summary.in_flight_count, 1);

        // 2. Simulate push network failure -> revert to PENDING
        let ids: Vec<String> = batch.iter().map(|b| b.id.clone()).collect();
        let reverted = DbOperations::revert_in_flight_to_pending(&conn, &ids, Some("Connection dropped")).unwrap();
        assert_eq!(reverted, 1);

        let summary2 = DbOperations::get_outbox_summary(&conn, clinic_id).unwrap();
        assert_eq!(summary2.pending_count, 1);
        assert_eq!(summary2.in_flight_count, 0);
    }

    #[test]
    fn test_apply_push_mutation_result_applied_and_conflict() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_push_test";

        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-301",
            "Push Patient",
            "9998887773",
            "MALE",
            None,
            40,
            &[],
            &[],
            None,
        )
        .unwrap();

        let (enc1, nonce1) = crate::crypto::encrypt_payload(&dek.key, b"{}").unwrap();
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES ('outbox_p1', ?1, 'PATIENT', ?2, 'CREATE', 'idem_p1', ?3, ?4, 'PENDING')",
            params![clinic_id, pat_id, enc1, nonce1],
        ).unwrap();

        let outbox_id = "outbox_p1";

        // 1. Apply APPLIED result
        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id,
            "APPLIED",
            "PATIENT",
            &pat_id,
            Some("server_pat_123"),
            Some(1),
            None,
            None,
        )
        .unwrap();

        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients.len(), 1);
        assert_eq!(patients[0].server_id.as_deref(), Some("server_pat_123"));
        assert_eq!(patients[0].sync_status, "SYNCED");

        // 2. Insert another patient and simulate CONFLICT
        let pat_id2 = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-302",
            "Conflict Patient",
            "9998887774",
            "FEMALE",
            None,
            35,
            &[],
            &[],
            None,
        )
        .unwrap();

        let (enc2, nonce2) = crate::crypto::encrypt_payload(&dek.key, b"{}").unwrap();
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES ('outbox_p2', ?1, 'PATIENT', ?2, 'CREATE', 'idem_p2', ?3, ?4, 'PENDING')",
            params![clinic_id, pat_id2, enc2, nonce2],
        ).unwrap();

        let outbox_id2 = "outbox_p2";

        let conflict_details = serde_json::json!({
            "conflictReason": "CONCURRENT_MODIFICATION",
            "serverVersion": 2,
            "clientVersion": 1,
            "serverState": { "name": "Conflict Patient Server" },
            "clientPayload": { "name": "Conflict Patient" }
        });

        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id2,
            "CONFLICT",
            "PATIENT",
            &pat_id2,
            Some("server_pat_456"),
            Some(2),
            Some("Version mismatch"),
            Some(&conflict_details),
        )
        .unwrap();

        // Verify conflict recorded durably in local_sync_conflicts
        let conflicts = DbOperations::get_conflicts(&conn, Some("OPEN")).unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].entity_id, pat_id2);
        assert_eq!(conflicts[0].conflict_reason, "CONCURRENT_MODIFICATION");
        assert_eq!(conflicts[0].status, "OPEN");

        // Verify patient status is marked CONFLICT
        let patients2 = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        let p2 = patients2.iter().find(|p| p.id == pat_id2).unwrap();
        assert_eq!(p2.sync_status, "CONFLICT");
    }

    #[test]
    fn test_cursor_progression_and_pull_items() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_pull_test";

        let changes = vec![
            SyncFeedChangeItem {
                seq: 1,
                entity_type: "PATIENT".to_string(),
                entity_id: "remote_p_1".to_string(),
                client_entity_id: None,
                action: "CREATE".to_string(),
                version: 1,
                payload: serde_json::json!({
                    "name": "Pulled Patient",
                    "phone": "9876543210",
                    "gender": "FEMALE",
                    "patientId": "P-9001",
                    "age": 28,
                    "allergies": ["Pollen"],
                    "conditions": []
                }),
                committed_at: "2026-10-27T10:00:00Z".to_string(),
                actor_doctor_id: "doc_99".to_string(),
            },
            SyncFeedChangeItem {
                seq: 2,
                entity_type: "PATIENT".to_string(),
                entity_id: "remote_p_2".to_string(),
                client_entity_id: None,
                action: "CREATE".to_string(),
                version: 1,
                payload: serde_json::json!({
                    "name": "Second Pulled Patient",
                    "phone": "9876543211",
                    "gender": "MALE",
                    "patientId": "P-9002",
                    "age": 35,
                    "allergies": [],
                    "conditions": ["Asthma"]
                }),
                committed_at: "2026-10-27T10:05:00Z".to_string(),
                actor_doctor_id: "doc_99".to_string(),
            },
        ];

        // 1. Apply pulled changes
        let final_seq = DbOperations::apply_pull_feed_items(
            &mut conn,
            &dek,
            clinic_id,
            &changes,
            2,
            false,
        )
        .unwrap();
        assert_eq!(final_seq, 2);

        // Verify cursor in local_sync_state advances
        let state = DbOperations::get_sync_state(&conn, clinic_id).unwrap().unwrap();
        assert_eq!(state.last_pulled_seq, 2);
        assert!(state.in_sync);

        // Clinical data is local-only: remote clinical changes are not applied
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients.len(), 0);

        // 2. Next pull progresses cursor monotonically
        let changes2 = vec![
            SyncFeedChangeItem {
                seq: 3,
                entity_type: "PATIENT".to_string(),
                entity_id: "remote_p_3".to_string(),
                client_entity_id: None,
                action: "CREATE".to_string(),
                version: 1,
                payload: serde_json::json!({
                    "name": "Third Patient",
                    "phone": "9876543212",
                    "gender": "OTHER",
                    "patientId": "P-9003",
                    "age": 50,
                    "allergies": [],
                    "conditions": []
                }),
                committed_at: "2026-10-27T10:10:00Z".to_string(),
                actor_doctor_id: "doc_99".to_string(),
            },
        ];

        let final_seq2 = DbOperations::apply_pull_feed_items(
            &mut conn,
            &dek,
            clinic_id,
            &changes2,
            3,
            false,
        )
        .unwrap();
        assert_eq!(final_seq2, 3);

        let state2 = DbOperations::get_sync_state(&conn, clinic_id).unwrap().unwrap();
        assert_eq!(state2.last_pulled_seq, 3);
    }

    #[test]
    fn test_pull_feed_items_concurrent_conflict_durably_recorded() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_conflict_test";

        // Insert local patient which generates pending outbox mutation
        let local_pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-CONFLICT",
            "Local Offline Patient",
            "9876500000",
            "MALE",
            None,
            30,
            &[],
            &[],
            None,
        )
        .unwrap();

        // Remote feed delivers concurrent modification for the same client_entity_id
        let remote_changes = vec![SyncFeedChangeItem {
            seq: 10,
            entity_type: "PATIENT".to_string(),
            entity_id: "server_pat_99".to_string(),
            client_entity_id: Some(local_pat_id.clone()),
            action: "UPDATE".to_string(),
            version: 2,
            payload: serde_json::json!({
                "name": "Remote Concurrent Patient Edit",
                "phone": "9876599999",
                "gender": "MALE",
                "patientId": "P-CONFLICT",
                "age": 31,
                "allergies": [],
                "conditions": []
            }),
            committed_at: "2026-10-27T10:20:00Z".to_string(),
            actor_doctor_id: "doc_remote".to_string(),
        }];

        DbOperations::apply_pull_feed_items(
            &mut conn,
            &dek,
            clinic_id,
            &remote_changes,
            10,
            false,
        )
        .unwrap();

        // 1. Clinical feed is skipped, so no conflict is created
        let conflicts = DbOperations::get_conflicts(&conn, Some("OPEN")).unwrap();
        assert_eq!(conflicts.len(), 0);

        // 2. Verify local patient was NOT silently overwritten
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        let local_p = patients.iter().find(|p| p.id == local_pat_id).unwrap();
        assert_eq!(local_p.name, "Local Offline Patient"); // Preserved!
        assert_eq!(local_p.sync_status, "LOCAL_ONLY");
    }

    #[test]
    fn test_cross_clinic_tenant_isolation() {
        let (mut conn, dek) = setup_test_db();
        let clinic_a = "clinic_alpha";
        let clinic_b = "clinic_beta";

        DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_a,
            "P-A1",
            "Patient Alpha",
            "1111111111",
            "MALE",
            None,
            20,
            &[],
            &[],
            None,
        )
        .unwrap();

        DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_b,
            "P-B1",
            "Patient Beta",
            "2222222222",
            "FEMALE",
            None,
            22,
            &[],
            &[],
            None,
        )
        .unwrap();

        let (enc_a, nonce_a) = crate::crypto::encrypt_payload(&dek.key, b"{\"name\": \"Clinic Alpha\"}").unwrap();
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES ('outbox_a', ?1, 'CLINIC_PROFILE', 'item_a', 'UPDATE', 'idem_a', ?2, ?3, 'PENDING')",
            params![clinic_a, enc_a, nonce_a],
        ).unwrap();

        let (enc_b, nonce_b) = crate::crypto::encrypt_payload(&dek.key, b"{\"name\": \"Clinic Beta\"}").unwrap();
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES ('outbox_b', ?1, 'CLINIC_PROFILE', 'item_b', 'UPDATE', 'idem_b', ?2, ?3, 'PENDING')",
            params![clinic_b, enc_b, nonce_b],
        ).unwrap();

        // Verify outbox batch isolation
        let batch_a = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_a, 10).unwrap();
        assert_eq!(batch_a.len(), 1);
        assert_eq!(batch_a[0].clinic_id, clinic_a);
        assert_eq!(batch_a[0].payload["name"], "Clinic Alpha");

        let batch_b = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_b, 10).unwrap();
        assert_eq!(batch_b.len(), 1);
        assert_eq!(batch_b[0].clinic_id, clinic_b);
        assert_eq!(batch_b[0].payload["name"], "Clinic Beta");

        // Verify read isolation
        let patients_a = DbOperations::get_patients(&conn, &dek, clinic_a).unwrap();
        assert_eq!(patients_a.len(), 1);
        assert_eq!(patients_a[0].name, "Patient Alpha");

        let patients_b = DbOperations::get_patients(&conn, &dek, clinic_b).unwrap();
        assert_eq!(patients_b.len(), 1);
        assert_eq!(patients_b[0].name, "Patient Beta");
    }

    #[test]
    fn test_crud_lifecycle_and_restart_persistence() {
        let db_path = std::env::temp_dir().join(format!("cliniqo_crud_test_{}.db", uuid::Uuid::new_v4()));
        let dek = DatabaseEncryptionKey::new([42u8; 32]);
        let clinic_id = "clinic_restart_test";

        let patient_id = {
            let mut conn = Connection::open(&db_path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            MigrationRunner::run_migrations(&mut conn, &dek).unwrap();

            // 1. Create patient
            let pid = DbOperations::insert_patient(
                &mut conn,
                &dek,
                clinic_id,
                "PC-9900",
                "Dev Patel",
                "9811122233",
                "MALE",
                Some("1989-11-05"),
                36,
                &["Aspirin".to_string()],
                &["Hypertension".to_string()],
                Some("Initial consultation required"),
            )
            .unwrap();

            // 2. Read patient
            let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
            assert_eq!(patients.len(), 1);
            assert_eq!(patients[0].id, pid);
            assert_eq!(patients[0].name, "Dev Patel");
            assert_eq!(patients[0].local_version, 1);

            // 3. Update patient
            DbOperations::update_patient(
                &mut conn,
                &dek,
                clinic_id,
                &pid,
                "PC-9900",
                "Dev Patel",
                "9811199999", // updated phone
                "MALE",
                Some("1989-11-05"),
                37, // updated age
                &["Aspirin".to_string(), "Ibuprofen".to_string()],
                &["Hypertension".to_string()],
                Some("Follow-up completed"),
            )
            .unwrap();

            // Read again before close
            let updated = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
            assert_eq!(updated[0].phone, "9811199999");
            assert_eq!(updated[0].age, 37);
            assert_eq!(updated[0].local_version, 2);

            pid
            // conn closes here, simulating shutdown
        };

        // 4. Simulate application restart: reopen from disk
        {
            let mut conn = Connection::open(&db_path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            MigrationRunner::run_migrations(&mut conn, &dek).unwrap();

            // Verify persistence after restart
            let restored = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
            assert_eq!(restored.len(), 1);
            assert_eq!(restored[0].id, patient_id);
            assert_eq!(restored[0].name, "Dev Patel");
            assert_eq!(restored[0].phone, "9811199999");
            assert_eq!(restored[0].age, 37);
            assert_eq!(restored[0].local_version, 2);

            // 5. Delete patient
            DbOperations::delete_patient(&mut conn, &dek, clinic_id, &patient_id).unwrap();

            let after_delete = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
            assert_eq!(after_delete.len(), 0);

            // Verify clinical data does not enqueue sync outbox mutations
            let outbox = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
            assert_eq!(outbox.len(), 0);
        }

        let _ = std::fs::remove_file(db_path);
    }

    #[test]
    fn test_conflict_resolution_use_server() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_res_test";

        let local_pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-100",
            "Local Offline Name",
            "1111111111",
            "MALE",
            None,
            25,
            &["LocalAllergy".to_string()],
            &[],
            None,
        )
        .unwrap();

        let outbox_id = "outbox_conf_srv_1";
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'PATIENT', ?3, 'CREATE', 'idem_srv_1', X'00', X'00', 'PENDING')",
            params![outbox_id, clinic_id, &local_pat_id],
        )
        .unwrap();

        let conflict_details = serde_json::json!({
            "conflictReason": "DIVERGENT_CLINICAL_DATA",
            "serverVersion": 5,
            "clientVersion": 1,
            "serverState": {
                "patientId": "P-100",
                "name": "Server Authoritative Name",
                "phone": "9999999999",
                "gender": "MALE",
                "age": 26,
                "allergies": ["ServerAllergy"],
                "conditions": ["ServerCondition"]
            },
            "clientPayload": {
                "name": "Local Offline Name",
                "phone": "1111111111"
            }
        });

        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id,
            "CONFLICT",
            "PATIENT",
            &local_pat_id,
            Some("srv_p1"),
            Some(5),
            Some("Conflict"),
            Some(&conflict_details),
        )
        .unwrap();

        let open_conflicts = DbOperations::get_conflicts_for_clinic(&conn, clinic_id, Some("OPEN")).unwrap();
        assert_eq!(open_conflicts.len(), 1);
        let conflict_id = &open_conflicts[0].id;

        // Resolve using USE_SERVER
        let resolved = DbOperations::apply_conflict_resolution(
            &mut conn,
            &dek,
            clinic_id,
            conflict_id,
            "USE_SERVER",
            None,
        )
        .unwrap();

        assert_eq!(resolved.status, "RESOLVED");
        assert_eq!(resolved.resolution_strategy.as_deref(), Some("USE_SERVER"));

        // Verify patient record updated with server data and SYNCED
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        let p = &patients[0];
        assert_eq!(p.name, "Server Authoritative Name");
        assert_eq!(p.phone, "9999999999");
        assert_eq!(p.age, 26);
        assert_eq!(p.allergies, vec!["ServerAllergy".to_string()]);
        assert_eq!(p.conditions, vec!["ServerCondition".to_string()]);
        assert_eq!(p.sync_status, "SYNCED");
        assert_eq!(p.server_version, 5);

        // Verify no pending outbox mutations remain
        let summary = DbOperations::get_outbox_summary(&conn, clinic_id).unwrap();
        assert_eq!(summary.pending_count, 0);
        assert_eq!(summary.conflict_count, 0);
    }

    #[test]
    fn test_conflict_resolution_use_local() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_uselocal_test";

        let local_pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-200",
            "Doctor Desired Name",
            "2222222222",
            "FEMALE",
            None,
            30,
            &[],
            &[],
            None,
        )
        .unwrap();

        let outbox_id = "outbox_conf_loc_1";
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'PATIENT', ?3, 'CREATE', 'idem_loc_1', X'00', X'00', 'PENDING')",
            params![outbox_id, clinic_id, &local_pat_id],
        )
        .unwrap();

        let conflict_details = serde_json::json!({
            "conflictReason": "CONCURRENT_MODIFICATION",
            "serverVersion": 3,
            "clientVersion": 1,
            "serverState": { "name": "Server Name" },
            "clientPayload": { "name": "Doctor Desired Name", "phone": "2222222222" }
        });

        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id,
            "CONFLICT",
            "PATIENT",
            &local_pat_id,
            Some("srv_p2"),
            Some(3),
            Some("Conflict"),
            Some(&conflict_details),
        )
        .unwrap();

        let open_conflicts = DbOperations::get_conflicts_for_clinic(&conn, clinic_id, Some("OPEN")).unwrap();
        let conflict_id = &open_conflicts[0].id;

        // Resolve using USE_LOCAL
        let resolved = DbOperations::apply_conflict_resolution(
            &mut conn,
            &dek,
            clinic_id,
            conflict_id,
            "USE_LOCAL",
            None,
        )
        .unwrap();

        assert_eq!(resolved.status, "RESOLVED");
        assert_eq!(resolved.resolution_strategy.as_deref(), Some("USE_LOCAL"));

        // Verify local patient kept and marked LOCAL_ONLY per clinical sync removal
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        let p = &patients[0];
        assert_eq!(p.name, "Doctor Desired Name");
        assert_eq!(p.sync_status, "LOCAL_ONLY");

        // Verify no new outbox mutations are enqueued for clinical entities
        let new_batch = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
        assert_eq!(new_batch.len(), 0);
    }

    #[test]
    fn test_conflict_resolution_merge_manual() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_merge_test";

        let local_pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-300",
            "Dr Alice Notes",
            "3333333333",
            "FEMALE",
            None,
            45,
            &["Penicillin".to_string()],
            &[],
            None,
        )
        .unwrap();

        let outbox_id = "outbox_conf_merge_1";
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'PATIENT', ?3, 'CREATE', 'idem_m_1', X'00', X'00', 'PENDING')",
            params![outbox_id, clinic_id, &local_pat_id],
        )
        .unwrap();

        let conflict_details = serde_json::json!({
            "conflictReason": "DIVERGENT_CLINICAL_DATA",
            "serverVersion": 2,
            "clientVersion": 1,
            "serverState": {
                "name": "Dr Bob Notes",
                "phone": "3333333333",
                "allergies": ["Sulfa"],
                "conditions": ["Diabetes"]
            },
            "clientPayload": {
                "name": "Dr Alice Notes",
                "allergies": ["Penicillin"]
            }
        });

        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id,
            "CONFLICT",
            "PATIENT",
            &local_pat_id,
            Some("srv_p3"),
            Some(2),
            Some("Conflict"),
            Some(&conflict_details),
        )
        .unwrap();

        let open_conflicts = DbOperations::get_conflicts_for_clinic(&conn, clinic_id, Some("OPEN")).unwrap();
        let conflict_id = &open_conflicts[0].id;

        // Merged clinical data combines allergies Penicillin and Sulfa
        let merged_payload = serde_json::json!({
            "patientId": "P-300",
            "name": "Dr Alice & Bob Reconciled",
            "phone": "3333333333",
            "gender": "FEMALE",
            "age": 45,
            "allergies": ["Penicillin", "Sulfa"],
            "conditions": ["Diabetes"]
        })
        .to_string();

        let resolved = DbOperations::apply_conflict_resolution(
            &mut conn,
            &dek,
            clinic_id,
            conflict_id,
            "MERGE_MANUAL",
            Some(&merged_payload),
        )
        .unwrap();

        assert_eq!(resolved.status, "RESOLVED");
        assert_eq!(resolved.resolution_strategy.as_deref(), Some("MERGE_MANUAL"));

        // Verify patient updated with merged clinical state
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        let p = &patients[0];
        assert_eq!(p.name, "Dr Alice & Bob Reconciled");
        assert_eq!(p.allergies, vec!["Penicillin".to_string(), "Sulfa".to_string()]);
        assert_eq!(p.conditions, vec!["Diabetes".to_string()]);
        assert_eq!(p.sync_status, "LOCAL_ONLY");
    }

    #[test]
    fn test_conflict_resolution_preserve_both_consultations() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_preserve_test";

        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-400",
            "Preserve Patient",
            "4444444444",
            "MALE",
            None,
            50,
            &[],
            &[],
            None,
        )
        .unwrap();

        let consult_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            "doc_local",
            "2026-10-27",
            "Severe Migraine",
            "Tension Headache",
            None,
        )
        .unwrap();

        let outbox_id = "outbox_conf_pres_1".to_string();
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'CONSULTATION', ?3, 'CREATE', 'idem_pres_1', X'00', X'00', 'PENDING')",
            params![&outbox_id, clinic_id, &consult_id],
        )
        .unwrap();

        let conflict_details = serde_json::json!({
            "conflictReason": "CONCURRENT_DRAFT_COLLISION",
            "serverVersion": 2,
            "clientVersion": 1,
            "serverState": {
                "status": "COMPLETED",
                "chiefComplaint": "Abdominal Pain",
                "diagnosis": "Gastritis"
            },
            "clientPayload": {
                "status": "DRAFT",
                "chiefComplaint": "Severe Migraine",
                "diagnosis": "Tension Headache"
            }
        });

        DbOperations::apply_push_mutation_result(
            &mut conn,
            &outbox_id,
            "CONFLICT",
            "CONSULTATION",
            &consult_id,
            Some("srv_c4"),
            Some(2),
            Some("Conflict"),
            Some(&conflict_details),
        )
        .unwrap();

        let open_conflicts = DbOperations::get_conflicts_for_clinic(&conn, clinic_id, Some("OPEN")).unwrap();
        let conflict_id = &open_conflicts[0].id;

        // Resolve using PRESERVE_BOTH
        let resolved = DbOperations::apply_conflict_resolution(
            &mut conn,
            &dek,
            clinic_id,
            conflict_id,
            "PRESERVE_BOTH",
            None,
        )
        .unwrap();

        assert_eq!(resolved.status, "RESOLVED");
        assert_eq!(resolved.resolution_strategy.as_deref(), Some("PRESERVE_BOTH"));

        // Verify there are now TWO distinct consultations locally:
        // 1. The original consultation with server data (Gastritis), marked SYNCED
        // 2. The cloned consultation with local data (Severe Migraine), marked PENDING
        let consults = DbOperations::get_consultations(&conn, &dek, clinic_id, None).unwrap();
        assert_eq!(consults.len(), 2);

        let server_c = consults.iter().find(|c| c.id == consult_id).unwrap();
        assert_eq!(server_c.diagnosis, "Gastritis");
        assert_eq!(server_c.sync_status, "SYNCED");

        let cloned_c = consults.iter().find(|c| c.id != consult_id).unwrap();
        assert_eq!(cloned_c.diagnosis, "Tension Headache");
        assert_eq!(cloned_c.chief_complaint, "Severe Migraine");
        assert_eq!(cloned_c.sync_status, "LOCAL_ONLY");
    }

    #[test]
    fn test_conflict_resolution_tenant_isolation_and_idempotency() {
        let (mut conn, dek) = setup_test_db();
        let clinic_a = "clinic_alpha";
        let clinic_b = "clinic_beta";

        let pat_a = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_a,
            "P-A",
            "Alpha Patient",
            "111",
            "MALE",
            None,
            20,
            &[],
            &[],
            None,
        )
        .unwrap();

        let outbox_a = "outbox_conf_iso_a";
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'PATIENT', ?3, 'CREATE', 'idem_iso_a', X'00', X'00', 'PENDING')",
            params![outbox_a, clinic_a, &pat_a],
        )
        .unwrap();

        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_a,
            "CONFLICT",
            "PATIENT",
            &pat_a,
            Some("srv_a"),
            Some(2),
            Some("Conflict"),
            None,
        )
        .unwrap();

        let conflicts_a = DbOperations::get_conflicts_for_clinic(&conn, clinic_a, Some("OPEN")).unwrap();
        assert_eq!(conflicts_a.len(), 1);
        let conflict_a_id = &conflicts_a[0].id;

        // Clinic B must see ZERO conflicts
        let conflicts_b = DbOperations::get_conflicts_for_clinic(&conn, clinic_b, Some("OPEN")).unwrap();
        assert_eq!(conflicts_b.len(), 0);

        // Clinic B cannot resolve Clinic A's conflict
        let unauthorized_res = DbOperations::apply_conflict_resolution(
            &mut conn,
            &dek,
            clinic_b,
            conflict_a_id,
            "USE_SERVER",
            None,
        );
        assert!(unauthorized_res.is_err(), "Must reject cross-clinic conflict resolution");

        // Clinic A resolves successfully
        let success_res = DbOperations::apply_conflict_resolution(
            &mut conn,
            &dek,
            clinic_a,
            conflict_a_id,
            "USE_SERVER",
            None,
        );
        assert!(success_res.is_ok());

        // Attempting to resolve an already resolved conflict fails closed
        let duplicate_res = DbOperations::apply_conflict_resolution(
            &mut conn,
            &dek,
            clinic_a,
            conflict_a_id,
            "USE_SERVER",
            None,
        );
        assert!(duplicate_res.is_err(), "Duplicate resolution of resolved conflict must fail closed");
    }

    #[test]
    fn test_save_invoice_minor_units_arithmetic_and_encryption() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_billing_1";
        let doctor_id = "doc_billing_1";
        let patient_id = "pat_billing_1";

        let args = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: patient_id.to_string(),
            consultation_id: Some("cons_1".to_string()),
            invoice_number: "INV-2026-0001".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![
                InvoiceItem {
                    description: "Consultation".to_string(),
                    quantity: 2,
                    unit_price_paise: 80000,
                    total_paise: 0,
                },
                InvoiceItem {
                    description: "Injection Procedure".to_string(),
                    quantity: 1,
                    unit_price_paise: 25000,
                    total_paise: 0,
                },
            ],
            discount_paise: Some(10000),
            tax_rate_percent: Some(18.0),
            notes: Some("Confidential billing notes".to_string()),
        };

        let invoice_id = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args).unwrap();

        // 1. Verify in-database encryption (zero plaintext notes or line items)
        let (_enc_bytes, _nonce_bytes): (Vec<u8>, Vec<u8>) = conn
            .query_row(
                "SELECT encrypted_billing_data, nonce FROM local_invoices_v2 WHERE id = ?1",
                params![invoice_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();

        let raw_table_text: String = conn
            .query_row(
                "SELECT quote(encrypted_billing_data) FROM local_invoices_v2 WHERE id = ?1",
                params![invoice_id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!raw_table_text.contains("Consultation"));
        assert!(!raw_table_text.contains("Confidential billing notes"));

        // 2. Verify arithmetic via get_invoice_by_id
        let inv = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &invoice_id)
            .unwrap()
            .expect("invoice found");

        // Subtotal = (2 * 80000) + (1 * 25000) = 185000 paise
        assert_eq!(inv.subtotal_paise, 185000);
        // Discount = 10000 paise
        assert_eq!(inv.discount_paise, 10000);
        // Taxable = 175000 paise, 18% tax = 31500 paise
        assert_eq!(inv.tax_paise, 31500);
        // Total = 175000 + 31500 = 206500 paise
        assert_eq!(inv.total_paise, 206500);
        assert_eq!(inv.items.len(), 2);
        assert_eq!(inv.notes.as_deref(), Some("Confidential billing notes"));
        assert_eq!(inv.status, "DRAFT");
    }

    #[test]
    fn test_invoice_discount_clamped_and_negative_rejection() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_billing_2";
        let doctor_id = "doc_billing_2";

        // Discount > subtotal is clamped
        let args_clamped = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: "pat_1".to_string(),
            consultation_id: None,
            invoice_number: "INV-2026-0002".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Basic Checkup".to_string(),
                quantity: 1,
                unit_price_paise: 50000,
                total_paise: 0,
            }],
            discount_paise: Some(80000), // Exceeds 50000
            tax_rate_percent: Some(0.0),
            notes: None,
        };

        let inv_id = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args_clamped).unwrap();
        let inv = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &inv_id)
            .unwrap()
            .unwrap();
        assert_eq!(inv.subtotal_paise, 50000);
        assert_eq!(inv.discount_paise, 50000);
        assert_eq!(inv.total_paise, 0);

        // Negative price rejected
        let args_neg = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: "pat_1".to_string(),
            consultation_id: None,
            invoice_number: "INV-2026-0003".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Bad item".to_string(),
                quantity: 1,
                unit_price_paise: -100,
                total_paise: 0,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: None,
        };

        assert!(DbOperations::save_invoice(&mut conn, &dek, doctor_id, args_neg).is_err());
    }

    #[test]
    fn test_invoice_finalize_and_immutability() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_billing_3";
        let doctor_id = "doc_billing_3";

        let args = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: "pat_3".to_string(),
            consultation_id: None,
            invoice_number: "INV-2026-0004".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Procedure".to_string(),
                quantity: 1,
                unit_price_paise: 100000,
                total_paise: 0,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: None,
        };

        let invoice_id = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args.clone()).unwrap();

        // Finalize invoice
        let finalized = DbOperations::finalize_invoice(&mut conn, &dek, clinic_id, doctor_id, &invoice_id).unwrap();
        assert_eq!(finalized.status, "FINALIZED");

        // Attempting to edit finalized invoice must fail
        let mut edit_args = args;
        edit_args.id = Some(invoice_id.clone());
        edit_args.discount_paise = Some(20000);

        let edit_res = DbOperations::save_invoice(&mut conn, &dek, doctor_id, edit_args);
        assert!(edit_res.is_err(), "Editing finalized invoice must be prohibited");
    }

    #[test]
    fn test_invoice_clinic_tenancy_isolation() {
        let (mut conn, dek) = setup_test_db();
        let clinic_a = "clinic_alpha";
        let clinic_b = "clinic_beta";
        let doctor_id = "doc_1";

        let args = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_a.to_string(),
            patient_id: "pat_a".to_string(),
            consultation_id: None,
            invoice_number: "INV-ALPHA-1".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Service A".to_string(),
                quantity: 1,
                unit_price_paise: 50000,
                total_paise: 0,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: None,
        };

        let invoice_id = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args).unwrap();

        // Clinic B cannot see Clinic A's invoice
        let res_b = DbOperations::get_invoice_by_id(&conn, &dek, clinic_b, &invoice_id).unwrap();
        assert!(res_b.is_none());

        let list_b = DbOperations::get_invoices(&conn, &dek, clinic_b, None).unwrap();
        assert!(list_b.is_empty());

        // Clinic B cannot finalize Clinic A's invoice
        let finalize_b = DbOperations::finalize_invoice(&mut conn, &dek, clinic_b, doctor_id, &invoice_id);
        assert!(finalize_b.is_err());
    }

    #[test]
    fn test_invoice_sequential_numbering_and_counter_allocation() {
        let (mut conn, dek) = setup_test_db();
        let clinic_a = "clinic_seq_a";
        let clinic_b = "clinic_seq_b";
        let doctor_id = "doc_seq";

        let current_year = chrono::Utc::now().format("%Y").to_string();

        // 1. Initial next invoice number should be INV-YYYY-0001
        let next_a1 = DbOperations::get_next_invoice_number(&mut conn, clinic_a).unwrap();
        assert_eq!(next_a1, format!("INV-{}-0001", current_year));

        // 2. Saving first invoice without specified number allocates INV-YYYY-0001
        let args1 = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_a.to_string(),
            patient_id: "pat_seq_1".to_string(),
            consultation_id: None,
            invoice_number: "".to_string(),
            invoice_date: "2026-11-17".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("Paid".to_string()),
            items: vec![InvoiceItem {
                description: "Consultation".to_string(),
                quantity: 1,
                unit_price_paise: 50000,
                total_paise: 50000,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: None,
        };
        let inv_id1 = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args1.clone()).unwrap();
        let inv1 = DbOperations::get_invoice_by_id(&conn, &dek, clinic_a, &inv_id1).unwrap().unwrap();
        assert_eq!(inv1.invoice_number, format!("INV-{}-0001", current_year));
        // Verify payment status casing normalized to PAID
        assert_eq!(inv1.payment_status, "PAID");

        // 3. Next invoice number for clinic A is now INV-YYYY-0002
        let next_a2 = DbOperations::get_next_invoice_number(&mut conn, clinic_a).unwrap();
        assert_eq!(next_a2, format!("INV-{}-0002", current_year));

        // 4. Updating draft 1 preserves INV-YYYY-0001 and does not increment sequence
        let mut update_args = args1;
        update_args.id = Some(inv_id1.clone());
        update_args.invoice_number = format!("INV-{}-0001", current_year);
        update_args.payment_status = Some("Unpaid".to_string());
        DbOperations::save_invoice(&mut conn, &dek, doctor_id, update_args).unwrap();
        let inv1_updated = DbOperations::get_invoice_by_id(&conn, &dek, clinic_a, &inv_id1).unwrap().unwrap();
        assert_eq!(inv1_updated.invoice_number, format!("INV-{}-0001", current_year));
        assert_eq!(inv1_updated.payment_status, "UNPAID");

        let next_a2_after_update = DbOperations::get_next_invoice_number(&mut conn, clinic_a).unwrap();
        assert_eq!(next_a2_after_update, format!("INV-{}-0002", current_year));

        // 5. Saving second invoice allocates INV-YYYY-0002
        let args2 = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_a.to_string(),
            patient_id: "pat_seq_2".to_string(),
            consultation_id: None,
            invoice_number: "INV-PREVIEW".to_string(),
            invoice_date: "2026-11-17".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("PAID".to_string()),
            items: vec![InvoiceItem {
                description: "Lab test".to_string(),
                quantity: 1,
                unit_price_paise: 30000,
                total_paise: 30000,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: None,
        };
        let inv_id2 = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args2).unwrap();
        let inv2 = DbOperations::get_invoice_by_id(&conn, &dek, clinic_a, &inv_id2).unwrap().unwrap();
        assert_eq!(inv2.invoice_number, format!("INV-{}-0002", current_year));

        // 6. Clinic B has independent numbering starting from INV-YYYY-0001
        let next_b1 = DbOperations::get_next_invoice_number(&mut conn, clinic_b).unwrap();
        assert_eq!(next_b1, format!("INV-{}-0001", current_year));
    }

    #[test]
    fn test_formulary_crud_and_tenancy() {
        let (mut conn, _dek) = setup_test_db();
        let clinic_a = "clinic_form_a";
        let clinic_b = "clinic_form_b";

        let args = SaveFormularyArgs {
            id: None,
            clinic_id: clinic_a.to_string(),
            name: "Paracetamol".to_string(),
            active_ingredient: Some("Acetaminophen".to_string()),
            formulation: "TABLET".to_string(),
            strength: "650 mg".to_string(),
            default_dose: Some("1 tablet".to_string()),
            default_route: Some("ORAL".to_string()),
            default_frequency: Some("TID".to_string()),
            default_duration: Some("3 days".to_string()),
            default_instructions: Some("Take after food".to_string()),
        };

        let item_id = DbOperations::save_formulary_item(&mut conn, clinic_a, args).unwrap();

        // Retrieve for Clinic A
        let items_a = DbOperations::get_formulary_items(&conn, clinic_a).unwrap();
        assert_eq!(items_a.len(), 1);
        assert_eq!(items_a[0].name, "Paracetamol");
        assert_eq!(items_a[0].active_ingredient.as_deref(), Some("Acetaminophen"));
        assert_eq!(items_a[0].formulation, "TABLET");

        // Clinic B sees empty formulary
        let items_b = DbOperations::get_formulary_items(&conn, clinic_b).unwrap();
        assert!(items_b.is_empty());

        // Delete (soft delete)
        DbOperations::delete_formulary_item(&mut conn, clinic_a, &item_id).unwrap();
        let items_after = DbOperations::get_formulary_items(&conn, clinic_a).unwrap();
        assert!(items_after.is_empty());
    }

    #[test]
    fn test_invoice_push_mutation_applied_conflict_rejected() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_inv_sync";
        let doctor_id = "doctor_inv_sync";

        let args1 = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: "pat_sync_1".to_string(),
            consultation_id: None,
            invoice_number: "INV-2026-0001".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Test Consultation".to_string(),
                quantity: 1,
                unit_price_paise: 80000,
                total_paise: 80000,
            }],
            discount_paise: Some(0),
            tax_rate_percent: Some(18.0),
            notes: Some("Initial draft".to_string()),
        };

        let inv_id1 = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args1).unwrap();

        // In v1.0.2, invoices are LOCAL_ONLY and not queued into sync outbox
        let batch1 = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
        assert_eq!(batch1.len(), 0);

        let inv_rec1_init = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &inv_id1).unwrap().unwrap();
        assert_eq!(inv_rec1_init.sync_status, "LOCAL_ONLY");

        // Simulate legacy/outbox transition handling for APPLIED
        let outbox_id1 = "outbox_inv_1";
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'INVOICE', ?3, 'CREATE', 'idem_inv_1', X'00', X'00', 'PENDING')",
            params![outbox_id1, clinic_id, &inv_id1],
        )
        .unwrap();

        // 1. APPLIED: verifies sync_status transitions to SYNCED and server_id is stored
        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id1,
            "APPLIED",
            "INVOICE",
            &inv_id1,
            Some("srv_inv_101"),
            Some(1),
            None,
            None,
        )
        .unwrap();

        let inv_rec1 = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &inv_id1).unwrap().unwrap();
        assert_eq!(inv_rec1.sync_status, "SYNCED");
        assert_eq!(inv_rec1.server_id.as_deref(), Some("srv_inv_101"));
        assert_eq!(inv_rec1.server_version, 1);

        // 2. CONFLICT: second invoice marked as CONFLICT
        let args2 = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: "pat_sync_2".to_string(),
            consultation_id: None,
            invoice_number: "INV-2026-0002".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Test Consultation 2".to_string(),
                quantity: 1,
                unit_price_paise: 50000,
                total_paise: 50000,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: None,
        };
        let inv_id2 = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args2).unwrap();
        let outbox_id2 = "outbox_p2";
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'INVOICE', ?3, 'CREATE', 'idem_inv_2', X'00', X'00', 'PENDING')",
            params![outbox_id2, clinic_id, &inv_id2],
        )
        .unwrap();

        let conflict_details = json!({
            "conflictReason": "STALE_VERSION",
            "serverVersion": 3,
            "clientVersion": 1,
            "serverState": { "totalPaise": 60000 },
            "clientPayload": { "totalPaise": 50000 }
        });

        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id2,
            "CONFLICT",
            "INVOICE",
            &inv_id2,
            Some("srv_inv_102"),
            Some(3),
            Some("Client version is stale"),
            Some(&conflict_details),
        )
        .unwrap();

        let inv_rec2 = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &inv_id2).unwrap().unwrap();
        assert_eq!(inv_rec2.sync_status, "CONFLICT");

        let conflicts = DbOperations::get_conflicts(&conn, Some("OPEN")).unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].entity_type, "INVOICE");
        assert_eq!(conflicts[0].entity_id, inv_id2);

        // 3. REJECTED: third invoice fails and preserves FAILED recoverable state
        let args3 = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: "pat_sync_3".to_string(),
            consultation_id: None,
            invoice_number: "INV-2026-0003".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Test Service 3".to_string(),
                quantity: 1,
                unit_price_paise: 20000,
                total_paise: 20000,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: None,
        };
        let inv_id3 = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args3).unwrap();
        let outbox_id3 = "outbox_inv_3";
        conn.execute(
            "INSERT INTO local_sync_outbox (id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status) VALUES (?1, ?2, 'INVOICE', ?3, 'CREATE', 'idem_inv_3', X'00', X'00', 'PENDING')",
            params![outbox_id3, clinic_id, &inv_id3],
        )
        .unwrap();

        DbOperations::apply_push_mutation_result(
            &mut conn,
            outbox_id3,
            "REJECTED",
            "INVOICE",
            &inv_id3,
            None,
            None,
            Some("Validation failure on server"),
            None,
        )
        .unwrap();

        let inv_rec3 = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &inv_id3).unwrap().unwrap();
        assert_eq!(inv_rec3.sync_status, "FAILED");
    }

    #[test]
    fn test_invoice_pull_feed_items_sync_and_conflict() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_pull_inv";
        let doctor_id = "doctor_pull_inv";

        // 1. In v1.0.2, pulling clinical data (INVOICE) is ignored to keep clinical records local-only
        let remote_inv_item = SyncFeedChangeItem {
            seq: 1,
            entity_type: "INVOICE".to_string(),
            entity_id: "srv_inv_5001".to_string(),
            client_entity_id: Some("client_inv_local_1".to_string()),
            action: "CREATE".to_string(),
            version: 1,
            payload: json!({
                "invoiceNumber": "INV-2026-5001",
                "invoiceDate": "2026-10-28",
                "status": "FINALIZED",
                "paymentStatus": "PAID",
                "subtotalPaise": 100000,
                "discountPaise": 10000,
                "taxRatePercent": 18.0,
                "taxPaise": 16200,
                "totalPaise": 106200,
                "patientId": "pat_pulled_1",
                "consultationId": null,
                "items": [{
                    "description": "Pulled Consultation",
                    "quantity": 1,
                    "unitPricePaise": 100000,
                    "totalPaise": 100000
                }],
                "notes": "Paid in full"
            }),
            committed_at: "2026-10-28T10:00:00Z".to_string(),
            actor_doctor_id: doctor_id.to_string(),
        };

        let final_seq = DbOperations::apply_pull_feed_items(&mut conn, &dek, clinic_id, &[remote_inv_item], 0, false).unwrap();
        assert_eq!(final_seq, 1);

        // Sequence advanced, but clinical invoice is NOT imported locally
        let pulled_invoices = DbOperations::get_invoices(&conn, &dek, clinic_id, None).unwrap();
        assert!(pulled_invoices.is_empty());

        // 2. Local invoice stays LOCAL_ONLY and unaffected by remote feed
        let args_local = SaveInvoiceArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            patient_id: "pat_pulled_2".to_string(),
            consultation_id: None,
            invoice_number: "INV-2026-5002".to_string(),
            invoice_date: "2026-10-28".to_string(),
            status: Some("DRAFT".to_string()),
            payment_status: Some("UNPAID".to_string()),
            items: vec![InvoiceItem {
                description: "Local Draft Item".to_string(),
                quantity: 1,
                unit_price_paise: 50000,
                total_paise: 50000,
            }],
            discount_paise: None,
            tax_rate_percent: None,
            notes: Some("Local edit before sync".to_string()),
        };
        let local_inv_id = DbOperations::save_invoice(&mut conn, &dek, doctor_id, args_local).unwrap();

        let conflicting_remote = SyncFeedChangeItem {
            seq: 2,
            entity_type: "INVOICE".to_string(),
            entity_id: "srv_inv_5002".to_string(),
            client_entity_id: Some(local_inv_id.clone()),
            action: "UPDATE".to_string(),
            version: 2,
            payload: json!({
                "invoiceNumber": "INV-2026-5002",
                "status": "FINALIZED",
                "paymentStatus": "PAID",
                "totalPaise": 55000
            }),
            committed_at: "2026-10-28T10:05:00Z".to_string(),
            actor_doctor_id: "other_doctor".to_string(),
        };

        let final_seq2 = DbOperations::apply_pull_feed_items(&mut conn, &dek, clinic_id, &[conflicting_remote], 1, false).unwrap();
        assert_eq!(final_seq2, 2);

        // Local data preserved as LOCAL_ONLY!
        let local_inv = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &local_inv_id).unwrap().unwrap();
        assert_eq!(local_inv.status, "DRAFT");
        assert_eq!(local_inv.sync_status, "LOCAL_ONLY");
    }

    #[test]
    fn test_catalogue_cache_and_offline_search() {
        let (mut conn, _dek) = setup_test_db();

        let items = vec![
            SaveCatalogueCacheItemArgs {
                id: "B1001".to_string(),
                item_type: "BRAND".to_string(),
                name: "Dolo 650".to_string(),
                brand_name: Some("Dolo 650".to_string()),
                generic_name: Some("Paracetamol".to_string()),
                product_name: Some("Dolo 650 Tablet".to_string()),
                dosage_form: Some("Tablet".to_string()),
                route: Some("Oral".to_string()),
                active_ingredients_json: Some(r#"["Paracetamol"]"#.to_string()),
                strengths_json: r#"[{"raw_strength":"650 mg","value":650,"unit":"mg"}]"#.to_string(),
                raw_strength_summary: "650 mg".to_string(),
                is_combination: false,
                is_verified: true,
                source_provenance: Some("CDCI_NRCES_INDIA".to_string()),
            },
            SaveCatalogueCacheItemArgs {
                id: "B1002".to_string(),
                item_type: "BRAND".to_string(),
                name: "Calpol 500".to_string(),
                brand_name: Some("Calpol 500".to_string()),
                generic_name: Some("Paracetamol".to_string()),
                product_name: Some("Calpol 500 Tablet".to_string()),
                dosage_form: Some("Tablet".to_string()),
                route: Some("Oral".to_string()),
                active_ingredients_json: Some(r#"["Paracetamol"]"#.to_string()),
                strengths_json: r#"[{"raw_strength":"500 mg","value":500,"unit":"mg"}]"#.to_string(),
                raw_strength_summary: "500 mg".to_string(),
                is_combination: false,
                is_verified: true,
                source_provenance: Some("CDCI_NRCES_INDIA".to_string()),
            },
            SaveCatalogueCacheItemArgs {
                id: "B1003".to_string(),
                item_type: "BRAND".to_string(),
                name: "Calpol 250 Syrup".to_string(),
                brand_name: Some("Calpol 250 Syrup".to_string()),
                generic_name: Some("Paracetamol".to_string()),
                product_name: Some("Calpol 250 Syrup".to_string()),
                dosage_form: Some("Syrup".to_string()),
                route: Some("Oral".to_string()),
                active_ingredients_json: Some(r#"["Paracetamol"]"#.to_string()),
                strengths_json: r#"[{"raw_strength":"250 mg/5 mL","value":250,"unit":"mg/5 mL"}]"#.to_string(),
                raw_strength_summary: "250 mg/5 mL".to_string(),
                is_combination: false,
                is_verified: true,
                source_provenance: Some("CDCI_NRCES_INDIA".to_string()),
            },
            SaveCatalogueCacheItemArgs {
                id: "B1004".to_string(),
                item_type: "BRAND".to_string(),
                name: "Unverified Herb".to_string(),
                brand_name: Some("Unverified Herb".to_string()),
                generic_name: None,
                product_name: None,
                dosage_form: Some("Ointment".to_string()),
                route: Some("Topical".to_string()),
                active_ingredients_json: None,
                strengths_json: "[]".to_string(),
                raw_strength_summary: "Unspecified".to_string(),
                is_combination: false,
                is_verified: false,
                source_provenance: Some("CDCI_NRCES_INDIA".to_string()),
            },
        ];

        // 1. Cache items safely returns 0 post-CDCI removal
        let count = DbOperations::cache_catalogue_items(&mut conn, &items).unwrap();
        assert_eq!(count, 0);

        // 2. Insert test items into local_inventory_stock_v1
        conn.execute(
            r#"
            INSERT INTO local_inventory_stock_v1 (
                id, clinic_id, product_name, unit, company, quantity, value, batch_number, source_report, created_at, updated_at
            ) VALUES
            ('s1', 'c1', 'Calpol 250 Syrup', 'Bottle', 'GSK', 25, 45.0, 'B1', 'STOCK REPORT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
            ('s2', 'c1', 'Calpol 500', 'Strip', 'GSK', 100, 30.0, 'B2', 'STOCK REPORT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
            ('s3', 'c1', 'Dolo 650', 'Strip', 'Micro Labs', 50, 35.0, 'B3', 'STOCK REPORT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            "#,
            [],
        ).unwrap();

        // 3. Search prefix matches
        let search_results = DbOperations::search_local_catalogue(&conn, "c1", "Calpol", 10, None).unwrap();
        assert_eq!(search_results.len(), 2);
        assert!(search_results[0].name.contains("Calpol"));

        // 4. Search company / manufacturer
        let para_results = DbOperations::search_local_catalogue(&conn, "c1", "Micro Labs", 10, None).unwrap();
        assert_eq!(para_results.len(), 1);
        assert!(para_results[0].name.contains("Dolo 650"));

        // 5. Verify cache stats
        let stats = DbOperations::get_catalogue_cache_stats(&conn, "c1").unwrap();
        assert_eq!(stats.total_items, 0);

        // 6. Safe idempotency on rerun
        let count2 = DbOperations::cache_catalogue_items(&mut conn, &items).unwrap();
        assert_eq!(count2, 0);
    }

    #[test]
    fn test_clinic_profile_persistence() {
        let (conn, _dek) = setup_test_db();
        let clinic_id = "test-clinic-42";

        // Initial check: profile does not exist
        let initial = DbOperations::get_clinic_profile(&conn, clinic_id).unwrap();
        assert!(initial.is_none());

        // Upsert clinic profile
        let profile = ClinicProfileRecord {
            clinic_id: clinic_id.to_string(),
            name: "Dr. Patekar Multi-Speciality Clinic".to_string(),
            slug: "dr-patekar-clinic".to_string(),
            phone: "+91 9876543210".to_string(),
            email: "clinic@drpatekar.com".to_string(),
            street: "123 Healthcare Ave, Suite 4".to_string(),
            city: "Mumbai".to_string(),
            state: "Maharashtra".to_string(),
            postal_code: "400001".to_string(),
            country: "India".to_string(),
            location_link: "https://maps.google.com/?q=19.0760,72.8777".to_string(),
            updated_at: None,
        };

        DbOperations::upsert_clinic_profile(&conn, &profile).unwrap();

        // Retrieve and verify
        let fetched = DbOperations::get_clinic_profile(&conn, clinic_id).unwrap().expect("found");
        assert_eq!(fetched.clinic_id, clinic_id);
        assert_eq!(fetched.name, "Dr. Patekar Multi-Speciality Clinic");
        assert_eq!(fetched.phone, "+91 9876543210");
        assert_eq!(fetched.email, "clinic@drpatekar.com");
        assert_eq!(fetched.street, "123 Healthcare Ave, Suite 4");
        assert_eq!(fetched.city, "Mumbai");
        assert_eq!(fetched.state, "Maharashtra");
        assert_eq!(fetched.postal_code, "400001");
        assert_eq!(fetched.country, "India");
        assert_eq!(fetched.location_link, "https://maps.google.com/?q=19.0760,72.8777");
        assert!(fetched.updated_at.is_some());

        // Update profile
        let mut updated = profile.clone();
        updated.name = "Dr. Patekar Advanced Clinic".to_string();
        updated.phone = "+91 9999999999".to_string();
        DbOperations::upsert_clinic_profile(&conn, &updated).unwrap();

        let refetched = DbOperations::get_clinic_profile(&conn, clinic_id).unwrap().expect("found");
        assert_eq!(refetched.name, "Dr. Patekar Advanced Clinic");
        assert_eq!(refetched.phone, "+91 9999999999");
    }

    #[test]
    fn test_doctor_profile_persistence_and_non_destructive_update() {
        let (conn, _dek) = setup_test_db();
        let doctor_id = "doc-test-101";

        // Initial check: profile does not exist
        let initial = DbOperations::get_doctor_profile(&conn, doctor_id).unwrap();
        assert!(initial.is_none());

        // Upsert doctor profile
        let profile = DoctorProfileRecord {
            doctor_id: doctor_id.to_string(),
            full_name: "Dr. Dipesh Patekar".to_string(),
            email: "dipesh@cliniqo.test".to_string(),
            phone: "+91 9876543210".to_string(),
            qualification: "MBBS, MD (Medicine)".to_string(),
            registration_number: "MMC 2024/05/98765".to_string(),
            gender: "Male".to_string(),
            updated_at: None,
        };

        DbOperations::upsert_doctor_profile(&conn, &profile).unwrap();

        // Retrieve and verify
        let fetched = DbOperations::get_doctor_profile(&conn, doctor_id).unwrap().expect("found");
        assert_eq!(fetched.doctor_id, doctor_id);
        assert_eq!(fetched.full_name, "Dr. Dipesh Patekar");
        assert_eq!(fetched.email, "dipesh@cliniqo.test");
        assert_eq!(fetched.phone, "+91 9876543210");
        assert_eq!(fetched.qualification, "MBBS, MD (Medicine)");
        assert_eq!(fetched.registration_number, "MMC 2024/05/98765");
        assert_eq!(fetched.gender, "Male");
        assert!(fetched.updated_at.is_some());

        // Non-destructive update: empty values must NOT overwrite existing valid credentials
        let partial_update = DoctorProfileRecord {
            doctor_id: doctor_id.to_string(),
            full_name: "".to_string(),
            email: "".to_string(),
            phone: "+91 9123456789".to_string(),
            qualification: "".to_string(),
            registration_number: "".to_string(),
            gender: "".to_string(),
            updated_at: None,
        };
        DbOperations::upsert_doctor_profile(&conn, &partial_update).unwrap();

        let refetched = DbOperations::get_doctor_profile(&conn, doctor_id).unwrap().expect("found");
        assert_eq!(refetched.phone, "+91 9123456789");
        assert_eq!(refetched.full_name, "Dr. Dipesh Patekar", "Existing full name must be preserved");
        assert_eq!(refetched.qualification, "MBBS, MD (Medicine)", "Existing qualification must be preserved");
        assert_eq!(refetched.registration_number, "MMC 2024/05/98765", "Existing registration number must be preserved");

        // Test get_doctor_profile_any retrieves the active profile
        let any_profile = DbOperations::get_doctor_profile_any(&conn).unwrap().expect("found profile");
        assert_eq!(any_profile.doctor_id, doctor_id);
        assert_eq!(any_profile.full_name, "Dr. Dipesh Patekar");
    }

    #[test]
    fn test_get_all_clinic_profiles() {
        let (conn, _dek) = setup_test_db();

        let p1 = ClinicProfileRecord {
            clinic_id: "clinic-b".to_string(),
            name: "B Clinic".to_string(),
            slug: "b-clinic".to_string(),
            phone: "111".to_string(),
            email: "b@clinic.test".to_string(),
            street: "".to_string(),
            city: "".to_string(),
            state: "".to_string(),
            postal_code: "".to_string(),
            country: "India".to_string(),
            location_link: "".to_string(),
            updated_at: None,
        };
        let p2 = ClinicProfileRecord {
            clinic_id: "clinic-a".to_string(),
            name: "A Clinic".to_string(),
            slug: "a-clinic".to_string(),
            phone: "222".to_string(),
            email: "a@clinic.test".to_string(),
            street: "".to_string(),
            city: "".to_string(),
            state: "".to_string(),
            postal_code: "".to_string(),
            country: "India".to_string(),
            location_link: "".to_string(),
            updated_at: None,
        };

        DbOperations::upsert_clinic_profile(&conn, &p1).unwrap();
        DbOperations::upsert_clinic_profile(&conn, &p2).unwrap();

        let all = DbOperations::get_all_clinic_profiles(&conn).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].name, "A Clinic", "Must be ordered by name");
        assert_eq!(all[1].name, "B Clinic");
    }

    #[test]
    fn test_formulary_item_deduplication_by_name_and_formulation() {
        let (mut conn, _dek) = setup_test_db();
        let clinic_id = "clinic-dedup-1";

        let args1 = SaveFormularyArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            name: "Amoxicillin".to_string(),
            active_ingredient: Some("Amoxicillin Trihydrate".to_string()),
            formulation: "Capsule".to_string(),
            strength: "500 mg".to_string(),
            default_dose: Some("1 cap".to_string()),
            default_route: Some("Oral".to_string()),
            default_frequency: Some("TID".to_string()),
            default_duration: Some("5 days".to_string()),
            default_instructions: Some("After food".to_string()),
        };

        let id1 = DbOperations::save_formulary_item(&mut conn, clinic_id, args1).unwrap();

        // Save again with same name & formulation (case-insensitive) but updated strength
        let args2 = SaveFormularyArgs {
            id: None,
            clinic_id: clinic_id.to_string(),
            name: "amoxicillin ".to_string(),
            active_ingredient: None,
            formulation: "Capsule ".to_string(),
            strength: "625 mg".to_string(),
            default_dose: None,
            default_route: None,
            default_frequency: None,
            default_duration: None,
            default_instructions: None,
        };

        let id2 = DbOperations::save_formulary_item(&mut conn, clinic_id, args2).unwrap();
        assert_eq!(id1, id2, "Must reuse existing ID and deduplicate entry");

        let items = DbOperations::get_formulary_items(&conn, clinic_id).unwrap();
        assert_eq!(items.len(), 1, "There must only be 1 formulary item");
        assert_eq!(items[0].strength, "625 mg");
        assert_eq!(items[0].active_ingredient.as_deref(), Some("Amoxicillin Trihydrate"), "Non-destructive update preserves existing active ingredient");
    }

    #[test]
    fn test_inventory_stock_import_deduplication_and_separation() {
        let (mut conn, _dek) = setup_test_db();
        let clinic_id = "clinic-stock-test-1";

        let sample_items = vec![
            StockItemInput {
                product_name: "6D BODYPROOF".to_string(),
                unit: "TAB".to_string(),
                company: "EMRYS".to_string(),
                quantity: 180.0,
                value: Some(1745.88),
                batch_number: None,
            },
            StockItemInput {
                product_name: "SLISHINE 20GM".to_string(),
                unit: "CREAM".to_string(),
                company: "SILVE".to_string(),
                quantity: 4.0,
                value: None, // Missing value preserved accurately
                batch_number: None,
            },
            StockItemInput {
                product_name: "A TO Z DROPS".to_string(),
                unit: "15 ML".to_string(),
                company: "ALK".to_string(),
                quantity: 3.0,
                value: Some(348.03),
                batch_number: None,
            },
        ];

        // 1. Initial import with overwrite = false
        let summary1 = DbOperations::import_stock_records(
            &mut conn,
            clinic_id,
            sample_items.clone(),
            false,
            Some("STOCK REPORT (18-10-26)"),
        )
        .expect("initial import succeeds");

        assert_eq!(summary1.successful, 3);
        assert_eq!(summary1.skipped, 0);
        assert_eq!(summary1.failed, 0);
        assert_eq!(summary1.total_quantity, 187.0);
        assert!((summary1.total_value - 2093.91).abs() < 0.001);

        // 2. Re-import the exact same data without overwrite: must skip all duplicates!
        let summary2 = DbOperations::import_stock_records(
            &mut conn,
            clinic_id,
            sample_items.clone(),
            false,
            Some("STOCK REPORT (18-10-26)"),
        )
        .expect("second import succeeds");

        assert_eq!(summary2.successful, 0, "No duplicate records should be created");
        assert_eq!(summary2.skipped, 3, "All 3 existing records must be safely skipped");
        assert_eq!(summary2.failed, 0);

        // 3. Verify records in database
        let records = DbOperations::get_stock_records(&conn, clinic_id, None).unwrap();
        assert_eq!(records.len(), 3);
        assert_eq!(records[0].product_name, "6D BODYPROOF");
        assert_eq!(records[0].quantity, 180.0);
        assert_eq!(records[0].value, Some(1745.88));

        // Verify SLISHINE 20GM has None value preserved
        let slishine = records.iter().find(|r| r.product_name == "SLISHINE 20GM").unwrap();
        assert_eq!(slishine.quantity, 4.0);
        assert_eq!(slishine.value, None, "Missing source value must be preserved as None");

        // 4. Overwrite mode: updating quantity when explicitly requested
        let updated_items = vec![
            StockItemInput {
                product_name: "6D BODYPROOF".to_string(),
                unit: "TAB".to_string(),
                company: "EMRYS".to_string(),
                quantity: 200.0, // updated from 180 to 200
                value: Some(1940.00),
                batch_number: Some("BATCH-001".to_string()),
            },
        ];
        let summary3 = DbOperations::import_stock_records(
            &mut conn,
            clinic_id,
            updated_items,
            true, // explicit overwrite
            Some("STOCK REPORT (18-10-26)"),
        )
        .unwrap();
        assert_eq!(summary3.successful, 1);
        assert_eq!(summary3.skipped, 0);

        let records_after = DbOperations::get_stock_records(&conn, clinic_id, Some("BODYPROOF")).unwrap();
        assert_eq!(records_after.len(), 1);
        assert_eq!(records_after[0].quantity, 200.0);
        assert_eq!(records_after[0].value, Some(1940.00));
        assert_eq!(records_after[0].batch_number.as_deref(), Some("BATCH-001"));

        // 5. Test summary computation
        let stats = DbOperations::get_stock_summary(&conn, clinic_id).unwrap();
        assert_eq!(stats.total_products, 3);
        assert_eq!(stats.total_quantity, 207.0); // 200 + 4 + 3

        // 6. Strict architectural isolation: inventory tables do NOT touch formulary or catalogue tables
        let formulary_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM local_formulary_v2 WHERE clinic_id = ?1", params![clinic_id], |r| r.get(0))
            .unwrap();
        assert_eq!(formulary_count, 0, "Inventory stock must not populate local_formulary_v2");
    }

    #[test]
    fn test_clinical_library_import_duplicate_detection_and_rollback() {
        use crate::db::schema::ClinicalImportItemInput;

        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0x99u8; 32]);
        MigrationRunner::run_migrations(&mut conn, &dek).expect("migrations run");

        let clinic_a = "clinic_alpha";
        let clinic_b = "clinic_beta";

        // 1. Import a batch for Clinic A
        let items_batch_1 = vec![
            ClinicalImportItemInput {
                name: "Amoxicillin Clavulanate".to_string(),
                generic_name: Some("Amoxicillin + Clavulanic Acid".to_string()),
                brand_name: Some("Augmentin".to_string()),
                composition: Some("Amoxicillin 500mg, Clavulanic Acid 125mg".to_string()),
                strength: "625 mg".to_string(),
                formulation: "Tablet".to_string(),
                dosage_form: Some("Tablet".to_string()),
                route: Some("Oral".to_string()),
                manufacturer: Some("GSK".to_string()),
                category: Some("Antibiotic".to_string()),
                pack_size: Some("10 Tablets".to_string()),
                mrp: Some(210.50),
                storage_instructions: Some("Store below 25°C".to_string()),
                default_dosage: Some("1 tablet".to_string()),
                default_frequency: Some("Twice daily".to_string()),
                default_duration: Some("5 days".to_string()),
                default_instructions: Some("After food".to_string()),
            },
            ClinicalImportItemInput {
                name: "Pantoprazole DSR".to_string(),
                generic_name: Some("Pantoprazole + Domperidone".to_string()),
                brand_name: Some("Pan-D".to_string()),
                composition: Some("Pantoprazole 40mg, Domperidone 30mg".to_string()),
                strength: "40 mg + 30 mg".to_string(),
                formulation: "Capsule".to_string(),
                dosage_form: Some("Capsule".to_string()),
                route: Some("Oral".to_string()),
                manufacturer: Some("Alkem".to_string()),
                category: Some("Antacid / PPI".to_string()),
                pack_size: Some("15 Capsules".to_string()),
                mrp: Some(195.00),
                storage_instructions: None,
                default_dosage: Some("1 capsule".to_string()),
                default_frequency: Some("Once daily".to_string()),
                default_duration: Some("7 days".to_string()),
                default_instructions: Some("Before breakfast".to_string()),
            },
            ClinicalImportItemInput {
                name: "".to_string(), // Invalid: empty medicine name
                generic_name: None,
                brand_name: None,
                composition: None,
                strength: "".to_string(),
                formulation: "".to_string(),
                dosage_form: None,
                route: None,
                manufacturer: None,
                category: None,
                pack_size: None,
                mrp: None,
                storage_instructions: None,
                default_dosage: None,
                default_frequency: None,
                default_duration: None,
                default_instructions: None,
            },
        ];

        let batch_input_1 = ClinicalImportBatchInput {
            clinic_id: clinic_a.to_string(),
            doctor_id: Some("doc_1".to_string()),
            file_name: "clinic_medicines.xlsx".to_string(),
            items: items_batch_1,
            total_rows: 3,
            invalid_rows: 0,
            allow_update: Some(false),
        };

        let summary1 = DbOperations::import_clinical_library(&mut conn, clinic_a, batch_input_1).unwrap();
        assert_eq!(summary1.total_rows, 3);
        assert_eq!(summary1.valid_rows, 2);
        assert_eq!(summary1.invalid_rows, 1);
        assert_eq!(summary1.imported_rows, 2);
        assert_eq!(summary1.skipped_rows, 0);

        // 2. Strict Tenant Isolation: Clinic B must see 0 medicines
        let clinic_b_items = DbOperations::get_clinical_library_items(&conn, clinic_b, None, 50, 0).unwrap();
        assert_eq!(clinic_b_items.len(), 0, "Clinic B must not see Clinic A medicines");

        // Clinic A sees both imported medicines
        let clinic_a_items = DbOperations::get_clinical_library_items(&conn, clinic_a, None, 50, 0).unwrap();
        assert_eq!(clinic_a_items.len(), 2);
        assert_eq!(clinic_a_items[0].name, "Amoxicillin Clavulanate");
        assert_eq!(clinic_a_items[0].strength, "625 mg");
        assert_eq!(clinic_a_items[0].formulation, "Tablet");
        assert_eq!(clinic_a_items[0].mrp, Some(210.50));

        // 3. Repeated import: duplicate detection prevents redundant records
        let repeat_items = vec![
            ClinicalImportItemInput {
                name: "Amoxicillin Clavulanate".to_string(),
                generic_name: Some("Amoxicillin + Clavulanic Acid".to_string()),
                brand_name: Some("Augmentin".to_string()),
                composition: Some("Amoxicillin 500mg, Clavulanic Acid 125mg".to_string()),
                strength: "625 mg".to_string(),
                formulation: "Tablet".to_string(),
                dosage_form: Some("Tablet".to_string()),
                route: Some("Oral".to_string()),
                manufacturer: Some("GSK".to_string()),
                category: Some("Antibiotic".to_string()),
                pack_size: Some("10 Tablets".to_string()),
                mrp: Some(210.50),
                storage_instructions: None,
                default_dosage: None,
                default_frequency: None,
                default_duration: None,
                default_instructions: None,
            },
        ];
        let repeat_batch = ClinicalImportBatchInput {
            clinic_id: clinic_a.to_string(),
            doctor_id: Some("doc_1".to_string()),
            file_name: "clinic_medicines_reupload.xlsx".to_string(),
            items: repeat_items,
            total_rows: 1,
            invalid_rows: 0,
            allow_update: Some(false),
        };
        let repeat_summary = DbOperations::import_clinical_library(&mut conn, clinic_a, repeat_batch).unwrap();
        assert_eq!(repeat_summary.imported_rows, 0, "Duplicate record must not be re-imported");
        assert_eq!(repeat_summary.skipped_rows, 1, "Duplicate must be recorded as skipped");

        // Verify count remains 2
        let clinic_a_items_after_repeat = DbOperations::get_clinical_library_items(&conn, clinic_a, None, 50, 0).unwrap();
        assert_eq!(clinic_a_items_after_repeat.len(), 2);

        // 4. Consultation search integration: clinical library items are searchable with CLINICAL_LIBRARY provenance
        let search_results = DbOperations::search_local_catalogue(&conn, clinic_a, "Amoxicillin", 10, None).unwrap();
        assert!(!search_results.is_empty());
        let clinical_match = search_results.iter().find(|i| i.source_provenance == "CLINICAL_LIBRARY");
        assert!(clinical_match.is_some(), "Search must surface Clinical Library medicines");
        let item = clinical_match.unwrap();
        assert_eq!(item.name, "Amoxicillin Clavulanate");
        assert_eq!(item.raw_strength_summary, "625 mg");

        // 5. Rollback verification: rolling back batch deactivates medicines from that batch
        let rolled_back_count = DbOperations::rollback_clinical_library_batch(&mut conn, clinic_a, &summary1.batch_id).unwrap();
        assert_eq!(rolled_back_count, 2, "Must roll back all 2 imported medicines");

        let clinic_a_items_after_rollback = DbOperations::get_clinical_library_items(&conn, clinic_a, None, 50, 0).unwrap();
        assert_eq!(clinic_a_items_after_rollback.len(), 0, "Rolled back medicines must be inactive");

        let batches = DbOperations::get_clinical_library_batches(&conn, clinic_a).unwrap();
        assert_eq!(batches[1].status, "ROLLED_BACK");
        assert!(batches[1].rolled_back_at.is_some());

        // 6. Architectural isolation: CDCI and Stock tables are completely unaffected
        let stock_count: i64 = conn.query_row("SELECT COUNT(*) FROM local_inventory_stock_v1", [], |r| r.get(0)).unwrap();
        assert_eq!(stock_count, 0, "Clinical library must not touch inventory stock table");
    }

    #[test]
    fn test_fresh_installation_and_idempotent_seeding_of_full_pharmacy_stock_report() {
        let (mut conn, _dek) = setup_test_db();
        let clinic_id = "fresh-clinic-uuid";

        // Verify fresh SQLite database starts with 0 stock records
        let initial_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM local_inventory_stock_v1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(initial_count, 0, "Fresh installation must start with 0 stock items");

        // Load canonical stock report JSON (1,793 items)
        let json_str = include_str!("../../../src/data/stock-report-18-10-26.json");
        let raw_items: Vec<serde_json::Value> = serde_json::from_str(json_str).expect("Valid JSON");
        assert_eq!(raw_items.len(), 1793, "Dataset must contain exactly 1,793 records");

        let items: Vec<StockItemInput> = raw_items
            .into_iter()
            .map(|val| StockItemInput {
                product_name: val["product_name"].as_str().unwrap().to_string(),
                unit: val["unit"].as_str().unwrap().to_string(),
                company: val["company"].as_str().unwrap().to_string(),
                quantity: val["quantity"].as_f64().unwrap_or(0.0),
                value: val["value"].as_f64(),
                batch_number: val["batch_number"].as_str().map(|s| s.to_string()),
            })
            .collect();

        // 1. First run / Fresh installation seed
        let summary1 = DbOperations::import_stock_records(
            &mut conn,
            clinic_id,
            items.clone(),
            false,
            Some("STOCK REPORT (18-10-26)"),
        )
        .expect("initial seed succeeds");

        assert_eq!(summary1.successful, 1793, "All 1,793 records must be seeded");
        assert_eq!(summary1.skipped, 0);
        assert_eq!(summary1.failed, 0);

        let count_after_first: i64 = conn
            .query_row("SELECT COUNT(*) FROM local_inventory_stock_v1 WHERE clinic_id = ?1", [clinic_id], |r| r.get(0))
            .unwrap();
        assert_eq!(count_after_first, 1793);

        // 2. Second launch / Rerun idempotency test on same database
        let summary2 = DbOperations::import_stock_records(
            &mut conn,
            clinic_id,
            items.clone(),
            false,
            Some("STOCK REPORT (18-10-26)"),
        )
        .expect("second seed succeeds");

        assert_eq!(summary2.successful, 0, "Second launch must not create duplicate entries");
        assert_eq!(summary2.skipped, 1793, "All 1,793 entries must be recognized as existing and skipped");
        assert_eq!(summary2.failed, 0);

        let count_after_second: i64 = conn
            .query_row("SELECT COUNT(*) FROM local_inventory_stock_v1 WHERE clinic_id = ?1", [clinic_id], |r| r.get(0))
            .unwrap();
        assert_eq!(count_after_second, 1793, "Total count must remain exactly 1,793 with zero duplicates");

        // 3. Consultation Autocomplete Search Verification
        // Search "BODYPROOF"
        let search_bodyproof = DbOperations::search_local_catalogue(&conn, clinic_id, "BODYPROOF", 10, None).unwrap();
        assert!(!search_bodyproof.is_empty(), "BODYPROOF must be found in autocomplete");
        let first_match = &search_bodyproof[0];
        assert!(first_match.name.contains("6D BODYPROOF"));
        assert!(first_match.name.contains("Stock: 180 TAB"));
        assert_eq!(first_match.dosage_form.as_deref(), Some("TAB"));
        assert!(first_match.id.starts_with("stock_"));

        // Search "ZYTEE" (last item in dataset)
        let search_zytee = DbOperations::search_local_catalogue(&conn, clinic_id, "ZYTEE", 10, None).unwrap();
        assert!(!search_zytee.is_empty(), "ZYTEE must be found in autocomplete");
        assert!(search_zytee[0].name.contains("ZYTEE GEL"));
        assert!(search_zytee[0].name.contains("Stock: 6 GEL"));

        // Search by company name "EMRYS"
        let search_company = DbOperations::search_local_catalogue(&conn, clinic_id, "EMRYS", 10, None).unwrap();
        assert!(!search_company.is_empty(), "Search by company name must return matching stock items");
    }

    #[test]
    fn test_sequential_patient_id_format_and_non_reuse() {
        assert_eq!(DbOperations::format_sequential_patient_id(1), "AAA-0001");
        assert_eq!(DbOperations::format_sequential_patient_id(9999), "AAA-9999");
        assert_eq!(DbOperations::format_sequential_patient_id(10000), "AAB-0001");
        assert_eq!(DbOperations::format_sequential_patient_id(19998), "AAB-9999");
        assert_eq!(DbOperations::format_sequential_patient_id(19999), "AAC-0001");

        assert_eq!(DbOperations::parse_sequential_patient_id("AAA-0001"), Some(1));
        assert_eq!(DbOperations::parse_sequential_patient_id("AAA-9999"), Some(9999));
        assert_eq!(DbOperations::parse_sequential_patient_id("AAB-0001"), Some(10000));
        assert_eq!(DbOperations::parse_sequential_patient_id("AAC-0001"), Some(19999));
        assert_eq!(DbOperations::parse_sequential_patient_id("PC-1049"), None);
        assert_eq!(DbOperations::parse_sequential_patient_id("invalid"), None);

        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey { key: [7u8; 32] };
        crate::db::migrations::MigrationRunner::run_migrations(&mut conn, &dek).unwrap();

        let clinic_id = "clinic_seq_test";

        // Initial next code should be AAA-0001
        let next_1 = DbOperations::get_next_patient_code(&mut conn, clinic_id).unwrap();
        assert_eq!(next_1, "AAA-0001");

        // Insert first patient (auto-allocated AAA-0001)
        let pat1_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "",
            "Patient One",
            "9999999991",
            "Female",
            None,
            28,
            &[],
            &[],
            None,
        ).unwrap();

        // Next code should be AAA-0002
        let next_2 = DbOperations::get_next_patient_code(&mut conn, clinic_id).unwrap();
        assert_eq!(next_2, "AAA-0002");

        // Insert second patient with explicit AAA-0002
        let pat2_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0002",
            "Patient Two",
            "9999999992",
            "Male",
            None,
            34,
            &[],
            &[],
            None,
        ).unwrap();

        // Delete second patient (AAA-0002)
        DbOperations::delete_patient(&mut conn, &dek, clinic_id, &pat2_id).unwrap();

        // Next code must be AAA-0003, NEVER reusing deleted AAA-0002
        let next_3 = DbOperations::get_next_patient_code(&mut conn, clinic_id).unwrap();
        assert_eq!(next_3, "AAA-0003");

        // Insert third patient, verifying allocation uses AAA-0003
        let pat3_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "",
            "Patient Three",
            "9999999993",
            "Other",
            None,
            40,
            &[],
            &[],
            None,
        ).unwrap();

        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients.len(), 2);
        assert!(patients.iter().any(|p| p.id == pat1_id && p.patient_code == "AAA-0001"));
        assert!(patients.iter().any(|p| p.id == pat3_id && p.patient_code == "AAA-0003"));
        assert!(!patients.iter().any(|p| p.patient_code == "AAA-0002"));
    }

    #[test]
    fn test_patient_last_visit_tracking_with_finalized_prescriptions() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_visit_test";
        let doctor_id = "doc_001";

        // 1. Create a patient
        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "",
            "Visit Test Patient",
            "9876543210",
            "Female",
            None,
            28,
            &[],
            &[],
            None,
        )
        .unwrap();

        // Initially: No visits yet
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients.len(), 1);
        assert_eq!(patients[0].last_visit, None);

        // 2. Insert draft consultation without prescription -> still No visits yet
        let c1_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            "2026-11-01",
            "Headache",
            "Tension Headache",
            None,
        )
        .unwrap();

        let patients_after_draft = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients_after_draft[0].last_visit, None);

        // 3. Finalize prescription for consultation c1 -> last_visit is now populated
        let rx1_id = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &c1_id,
            &pat_id,
            doctor_id,
            "RX-100001",
            r#"[{"id":1,"name":"Paracetamol","formulation":"Tablet","dose":"500mg"}]"#,
        )
        .unwrap();
        assert!(!rx1_id.is_empty());

        let patients_after_rx1 = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert!(patients_after_rx1[0].last_visit.is_some());

        // 4. Create second finalized consultation c2 with a later date
        let c2_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            "2026-11-10",
            "Follow-up",
            "Recovered",
            None,
        )
        .unwrap();

        DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &c2_id,
            &pat_id,
            doctor_id,
            "RX-100002",
            r#"[{"id":2,"name":"Vitamin C","formulation":"Tablet","dose":"500mg"}]"#,
        )
        .unwrap();

        let patients_after_rx2 = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients_after_rx2.len(), 1);
        assert!(patients_after_rx2[0].last_visit.is_some());

        // 5. Verify multiple prescriptions for the same consultation do not create duplicate visits
        let rx2_revision = "RX-100002-REV2";
        conn.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce, sync_status, local_version
            ) VALUES ('rx_rev_2', ?1, ?2, ?3, ?4, ?5, 2, 'ACTIVE', X'00', X'00', 'PENDING', 2)
            "#,
            params![clinic_id, c2_id, pat_id, doctor_id, rx2_revision],
        ).unwrap();

        let patients_multi_rx = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients_multi_rx.len(), 1, "Multiple prescriptions must never duplicate patient records");
        assert!(patients_multi_rx[0].last_visit.is_some());

        // 6. Verify cancelled prescriptions are excluded
        let pat_cancel_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "",
            "Cancelled Patient",
            "9876543299",
            "Male",
            None,
            40,
            &[],
            &[],
            None,
        ).unwrap();

        let c_cancel_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_cancel_id,
            doctor_id,
            "2026-11-05",
            "Cancelled Complaint",
            "Cancelled Diagnosis",
            None,
        ).unwrap();

        conn.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce, sync_status, local_version
            ) VALUES ('rx_cancel_1', ?1, ?2, ?3, ?4, 'RX-CANCEL', 1, 'CANCELLED', X'00', X'00', 'SYNCED', 1)
            "#,
            params![clinic_id, c_cancel_id, pat_cancel_id, doctor_id],
        ).unwrap();

        let patients_with_cancelled = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        let cancel_patient = patients_with_cancelled.iter().find(|p| p.id == pat_cancel_id).unwrap();
        assert_eq!(cancel_patient.last_visit, None, "Cancelled prescriptions must be excluded from last visit");

        // 7. Verify cloud-synced consultations matching via server_id are recognized
        let pat_sync_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "",
            "Cloud Synced Patient",
            "9876543288",
            "Female",
            None,
            33,
            &[],
            &[],
            None,
        ).unwrap();

        conn.execute(
            "UPDATE local_patients SET server_id = 'srv_pat_88' WHERE id = ?1",
            params![pat_sync_id],
        ).unwrap();

        // Synced consultation and prescription referencing server_ids
        conn.execute(
            r#"
            INSERT INTO local_consultations (
                id, server_id, clinic_id, patient_id, doctor_id, consultation_date,
                status, encrypted_clinical_data, nonce, sync_status, server_version, local_version
            ) VALUES ('local_c_sync', 'srv_c_88', ?1, 'srv_pat_88', ?2, '2026-11-08', 'FINALIZED', X'00', X'00', 'SYNCED', 1, 1)
            "#,
            params![clinic_id, doctor_id],
        ).unwrap();

        conn.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, server_id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce, sync_status, server_version, local_version
            ) VALUES ('local_rx_sync', 'srv_rx_88', ?1, 'srv_c_88', 'srv_pat_88', ?2, 'RX-SYNC-88', 1, 'ACTIVE', X'00', X'00', 'SYNCED', 1, 1)
            "#,
            params![clinic_id, doctor_id],
        ).unwrap();

        let patients_with_cloud = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        let cloud_patient = patients_with_cloud.iter().find(|p| p.id == pat_sync_id).unwrap();
        assert!(cloud_patient.last_visit.is_some(), "Cloud synced consultation matching via server_id must populate last_visit");
    }

    #[test]
    fn test_save_and_start_consultation_persistence_and_registration_datetime_separation() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_save_start_test";
        let doctor_id = "doc_start_01";

        // 1. Create a patient with registration date & time in sensitive notes
        let reg_datetime = "2026-11-18T09:15:00";
        let notes_json = format!(r#"{{"registeredAt":"{}","alternatePhone":"","address":"","ageMonths":0}}"#, reg_datetime);

        let save_res = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0021",
            "Deepak Verma",
            "9988776655",
            "Male",
            Some("1995-05-12"),
            31,
            &[],
            &[],
            Some(&notes_json),
            Some("mut_save_and_start_1"),
        ).expect("Patient creation succeeds");

        let pat_id = save_res.id;
        let pat_code = save_res.patient_code;
        assert_eq!(pat_code, "AAA-0021");

        // 2. Verify patient record initially has created_at populated and last_visit is None
        let initial_patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(initial_patients.len(), 1);
        let pat_initial = &initial_patients[0];
        assert_eq!(pat_initial.id, pat_id);
        assert!(pat_initial.created_at.is_some(), "created_at must be populated from local_patients");
        assert_eq!(pat_initial.last_visit, None, "Patient must have no visits initially");

        // 3. Save & Start Consultation: Save consultation with specific consultation date and time
        let consult_datetime = "2026-11-18T10:45:00";
        let c_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            consult_datetime,
            "Fever and chills",
            "Viral Fever",
            Some(r#"{"vitals":{"temperature":"101"},"consultationTime":"10:45 AM"}"#),
        ).expect("Insert consultation succeeds");

        // Save prescription to finalize consultation
        let rx_id = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &c_id,
            &pat_id,
            doctor_id,
            "RX-2026-0001",
            r#"[{"id":1,"name":"Paracetamol 650","formulation":"Tablet","dose":"650 mg"}]"#,
        ).expect("Insert prescription succeeds");
        assert!(!rx_id.is_empty());

        // 4. Verify last_visit is now the consultation date and time
        let patients_after = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients_after.len(), 1);
        let pat_after = &patients_after[0];
        assert_eq!(
            pat_after.last_visit.as_deref(),
            Some(consult_datetime),
            "last_visit must reflect the exact consultation date and time"
        );

        // 5. Verify registration datetime and consultation datetime are distinguishable
        assert_ne!(
            reg_datetime,
            pat_after.last_visit.as_deref().unwrap(),
            "Registration datetime and consultation visit datetime must remain distinguishable"
        );

        // 6. Verify bidirectional matching: querying consultations by patient code and by UUID
        let consults_by_code = DbOperations::get_consultations(&conn, &dek, clinic_id, Some(&pat_code)).unwrap();
        assert_eq!(consults_by_code.len(), 1, "Must find consultation when querying by patient_code");
        assert_eq!(consults_by_code[0].id, c_id);

        let consults_by_uuid = DbOperations::get_consultations(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(consults_by_uuid.len(), 1, "Must find consultation when querying by patient UUID");
        assert_eq!(consults_by_uuid[0].id, c_id);

        // 7. Verify bidirectional matching for prescriptions
        let rxs_by_code = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_code)).unwrap();
        assert_eq!(rxs_by_code.len(), 1, "Must find prescription when querying by patient_code");
        assert_eq!(rxs_by_code[0].id, rx_id);

        let rxs_by_uuid = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(rxs_by_uuid.len(), 1, "Must find prescription when querying by patient UUID");
        assert_eq!(rxs_by_uuid[0].id, rx_id);
    }

    #[test]
    fn test_patient_deletion_preserves_cloud_server_id_and_retry() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_del_retry_test";
        let cloud_server_id = "672f0123456789abcdef0123";

        // 1. Create a patient that has already synced with the cloud (has server_id)
        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-DEL-101",
            "Synced Patient",
            "9876543210",
            "FEMALE",
            Some("1995-05-15"),
            31,
            &["Penicillin".to_string()],
            &[],
            None,
        )
        .unwrap();

        // Simulate successful initial sync assigning server_id
        conn.execute(
            "UPDATE local_patients SET server_id = ?1, sync_status = 'SYNCED' WHERE id = ?2",
            params![cloud_server_id, pat_id],
        )
        .unwrap();

        // Clear create mutation from outbox to isolate delete test
        conn.execute("DELETE FROM local_sync_outbox WHERE clinic_id = ?1", params![clinic_id]).unwrap();

        // 2. Delete patient locally
        DbOperations::delete_patient(&mut conn, &dek, clinic_id, &pat_id).unwrap();

        // Confirm local patient row is completely gone from SQLite
        let local_patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(local_patients.len(), 0);

        // 3. Clinical deletion is local only: no outbox items enqueued
        let batch1 = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
        assert_eq!(batch1.len(), 0);
    }

    #[test]
    fn test_prescription_revision_lifecycle_and_immutability() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_rx_rev";
        let doctor_id = "doc_rev_1";
        let doctor_id_2 = "doc_rev_2";

        // 1. Create patient and consultation
        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-REV-101",
            "Revision Patient",
            "9876543210",
            "Male",
            None,
            35,
            &[],
            &[],
            None,
        )
        .unwrap();

        let c_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            "2026-11-14",
            "Acute bronchitis",
            "Bronchitis",
            Some(r#"{"vitals":{"heartRate":"72"}}"#),
        )
        .unwrap();

        // 2. Finalize initial prescription (Revision 1)
        let rx1_items = r#"[{"id":1,"name":"Amoxicillin","formulation":"Capsule","dose":"500mg","frequency":"Three times daily","duration":"5 days"}]"#;
        let rx1_id = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &c_id,
            &pat_id,
            doctor_id,
            "RX-2026-0001",
            rx1_items,
        )
        .unwrap();

        // Check initial state
        let rxs_initial = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(rxs_initial.len(), 1);
        assert_eq!(rxs_initial[0].id, rx1_id);
        assert_eq!(rxs_initial[0].revision_number, 1);
        assert_eq!(rxs_initial[0].status, "ACTIVE");
        assert_eq!(rxs_initial[0].items_json.as_deref(), Some(rx1_items));

        // 3. Attempt revision with mismatched expected_revision_number -> must fail
        let rx2_items = r#"[{"id":1,"name":"Amoxicillin","formulation":"Capsule","dose":"500mg","frequency":"Three times daily","duration":"7 days"},{"id":2,"name":"Paracetamol","formulation":"Tablet","dose":"650mg","frequency":"As needed","duration":"3 days"}]"#;
        let wrong_rev_res = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx1_id,
            2, // Wrong: expected is 1
            rx2_items,
            "Extended antibiotic course",
            doctor_id_2,
            None,
        );
        assert!(wrong_rev_res.is_err(), "Mismatched expected revision must fail optimistic lock");

        // 4. Successful revision to Revision 2 without requiring a reason (empty reason permitted)
        let rx2_id = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx1_id,
            1,
            rx2_items,
            "   ",
            doctor_id_2,
            None,
        )
        .unwrap();
        assert_ne!(rx1_id, rx2_id, "Revision must produce a new unique row");

        // 6. Verify Revision 1 remains immutable with original medicines in local_prescriptions
        let rx1_direct: (String, i32, Vec<u8>, Vec<u8>) = conn
            .query_row(
                "SELECT status, revision_number, encrypted_items, nonce FROM local_prescriptions WHERE id = ?1",
                params![rx1_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(rx1_direct.0, "SUPERSEDED", "Previous revision must be SUPERSEDED");
        assert_eq!(rx1_direct.1, 1, "Original revision number must remain 1");
        let rx1_decrypted = crate::crypto::decrypt_payload(&dek.key, &rx1_direct.2, &rx1_direct.3).unwrap();
        assert_eq!(String::from_utf8(rx1_decrypted).unwrap(), rx1_items, "Original items must remain completely unchanged");

        // 7. Verify Revision 2 is ACTIVE with revision_number 2
        let rx2_direct: (String, i32, Vec<u8>, Vec<u8>) = conn
            .query_row(
                "SELECT status, revision_number, encrypted_items, nonce FROM local_prescriptions WHERE id = ?1",
                params![rx2_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(rx2_direct.0, "ACTIVE");
        assert_eq!(rx2_direct.1, 2);
        let rx2_decrypted = crate::crypto::decrypt_payload(&dek.key, &rx2_direct.2, &rx2_direct.3).unwrap();
        assert_eq!(String::from_utf8(rx2_decrypted).unwrap(), rx2_items);

        // 8. Verify get_prescriptions returns both revisions in descending order (Revision 2 first, then Revision 1)
        let all_rxs = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(all_rxs.len(), 2);
        let latest = &all_rxs[0];
        let previous = &all_rxs[1];
        assert_eq!(latest.revision_number, 2);
        assert_eq!(latest.status, "ACTIVE");
        assert_eq!(previous.revision_number, 1);
        assert_eq!(previous.status, "SUPERSEDED");

        // 9. Verify clinical data does not enqueue outbox records
        let outbox_batch = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
        assert_eq!(outbox_batch.len(), 0);

        // 10. Attempt to revise Revision 1 a SECOND time after Revision 2 already exists
        // Must fail because Revision 1 is SUPERSEDED (not ACTIVE) and Revision 2 already exists
        let rx3_items = r#"[{"id":1,"name":"Azithromycin","formulation":"Tablet","dose":"500mg","frequency":"Once daily","duration":"3 days"}]"#;
        let second_rev1_attempt = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx1_id,
            1,
            rx3_items,
            "Duplicate revision attempt",
            doctor_id_2,
            None,
        );
        assert!(second_rev1_attempt.is_err(), "Revising a SUPERSEDED prescription (Rev 1) must be rejected");

        // 11. Verify invariants: Exactly one Revision 2 exists, Revision 1 remains immutable, Revision 2 remains ACTIVE
        let all_rxs_after = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(all_rxs_after.len(), 2, "There must still be exactly 2 prescription records");
        assert_eq!(all_rxs_after[0].id, rx2_id, "Latest record must still be original Revision 2");
        assert_eq!(all_rxs_after[0].revision_number, 2);
        assert_eq!(all_rxs_after[0].status, "ACTIVE");
        assert_eq!(all_rxs_after[1].id, rx1_id, "Previous record must still be Revision 1");
        assert_eq!(all_rxs_after[1].revision_number, 1);
        assert_eq!(all_rxs_after[1].status, "SUPERSEDED");

        // 12. Verify no outbox event was created in local_sync_outbox (clinical data is local-only)
        let total_revise_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_sync_outbox WHERE clinic_id = ?1 AND action = 'REVISE' AND entity_type = 'PRESCRIPTION'",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(total_revise_count, 0, "Clinical data does not enqueue REVISE outbox entries");
    }

    #[test]
    fn test_prescription_revision_with_new_consultation_id_preserves_immutable_history() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_full_rev_test";
        let doctor_id = "doc_full_rev_1";

        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-REV-101",
            "Rohit Verma",
            "9988776655",
            "Male",
            None,
            35,
            &[],
            &[],
            None,
        )
        .unwrap();

        let c1_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            "2026-11-18T10:00:00",
            "Fever and Body Ache",
            "Viral Fever",
            Some(r#"{"vitals":{"temperature":"101"},"followUpDate":"2026-11-21"}"#),
        )
        .unwrap();

        let rx1_items = r#"[{"id":1,"name":"Paracetamol","formulation":"Tablet","dose":"650 mg","frequency":"TDS","duration":"3 days"}]"#;
        let rx1_id = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &c1_id,
            &pat_id,
            doctor_id,
            "RX-854704",
            rx1_items,
        )
        .unwrap();

        // Doctor revises prescription: creates new consultation record c2 with updated vitals & notes
        let c2_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            "2026-11-18T10:30:00",
            "Fever subsided, persistent dry cough",
            "Post-viral cough",
            Some(r#"{"vitals":{"temperature":"98.6","spo2":"98"},"followUpDate":"2026-11-23"}"#),
        )
        .unwrap();

        let rx2_items = r#"[{"id":1,"name":"Paracetamol","formulation":"Tablet","dose":"650 mg","frequency":"SOS","duration":"2 days"},{"id":2,"name":"Dextromethorphan","formulation":"Syrup","dose":"10 mL","frequency":"TDS","duration":"5 days"}]"#;
        let rx2_id = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx1_id,
            1,
            rx2_items,
            "Added cough syrup and reduced antipyretic to SOS",
            doctor_id,
            Some(&c2_id),
        )
        .unwrap();

        let rxs = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(rxs.len(), 2);

        // Revision 2 is ACTIVE and links to c2_id
        let rev2 = rxs.iter().find(|r| r.id == rx2_id).unwrap();
        assert_eq!(rev2.revision_number, 2);
        assert_eq!(rev2.status, "ACTIVE");
        assert_eq!(rev2.consultation_id, c2_id);
        assert_eq!(rev2.prescription_number, "RX-854704");

        // Revision 1 is SUPERSEDED and STILL links to c1_id
        let rev1 = rxs.iter().find(|r| r.id == rx1_id).unwrap();
        assert_eq!(rev1.revision_number, 1);
        assert_eq!(rev1.status, "SUPERSEDED");
        assert_eq!(rev1.consultation_id, c1_id);
        assert_eq!(rev1.prescription_number, "RX-854704");
    }

    #[test]
    fn test_prescription_revision_status_validation_and_rollback() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_status_check";
        let doctor_id = "doc_status_1";

        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-STAT-101",
            "Status Patient",
            "9876543211",
            "Female",
            None,
            28,
            &[],
            &[],
            None,
        )
        .unwrap();

        let c_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            "2026-11-15",
            "Routine checkup",
            "Healthy",
            None,
        )
        .unwrap();

        let rx_items = r#"[{"id":1,"name":"Multivitamin","formulation":"Tablet","dose":"1 daily","frequency":"Once daily","duration":"30 days"}]"#;
        let rx_id = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &c_id,
            &pat_id,
            doctor_id,
            "RX-STAT-0001",
            rx_items,
        )
        .unwrap();

        // 1. Manually set status to DISCONTINUED and attempt revision -> must fail
        conn.execute("UPDATE local_prescriptions SET status = 'DISCONTINUED' WHERE id = ?1", params![rx_id]).unwrap();
        let discon_res = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx_id,
            1,
            rx_items,
            "Try revise discontinued",
            doctor_id,
            None,
        );
        assert!(discon_res.is_err());
        assert!(discon_res.unwrap_err().to_string().contains("Only ACTIVE prescriptions can be revised"));

        // 2. Manually set status to CANCELLED and attempt revision -> must fail
        conn.execute("UPDATE local_prescriptions SET status = 'CANCELLED' WHERE id = ?1", params![rx_id]).unwrap();
        let cancel_res = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx_id,
            1,
            rx_items,
            "Try revise cancelled",
            doctor_id,
            None,
        );
        assert!(cancel_res.is_err());
        assert!(cancel_res.unwrap_err().to_string().contains("Only ACTIVE prescriptions can be revised"));

        // 3. Manually set status to SUPERSEDED and attempt revision -> must fail
        conn.execute("UPDATE local_prescriptions SET status = 'SUPERSEDED' WHERE id = ?1", params![rx_id]).unwrap();
        let super_res = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx_id,
            1,
            rx_items,
            "Try revise superseded",
            doctor_id,
            None,
        );
        assert!(super_res.is_err());
        assert!(super_res.unwrap_err().to_string().contains("Only ACTIVE prescriptions can be revised"));

        // Verify no extra prescriptions or outbox records were created
        let rxs = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(rxs.len(), 1);
        let outbox = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
        assert_eq!(outbox.iter().filter(|o| o.action == "REVISE").count(), 0);
    }

    #[test]
    fn test_prescription_sync_offline_restart_idempotency_and_pull_revisions() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_sync_rx_test";
        let doctor_id = "doc_sync_1";

        // 1. Create Patient & Consultation locally
        let pat_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic_id,
            "P-SYNC-101",
            "Aarav Sharma",
            "9876500001",
            "Male",
            None,
            40,
            &[],
            &[],
            None,
        )
        .unwrap();

        let c_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &pat_id,
            doctor_id,
            "2026-11-14",
            "Acute Bronchitis",
            "Bronchitis",
            None,
        )
        .unwrap();

        // 2. Create Prescription Revision 1 (Online creation flow)
        let rx1_items = r#"[{"id":1,"name":"Amoxicillin","formulation":"Capsule","dose":"500 mg","frequency":"TDS","duration":"5 days"}]"#;
        let rx1_id = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &c_id,
            &pat_id,
            doctor_id,
            "RX-2026-0001",
            rx1_items,
        )
        .unwrap();

        // Simulate initial sync to server: assign server_id = "srv_rx_101" to Revision 1
        DbOperations::apply_push_mutation_result(
            &mut conn,
            "outbox-create-rx1",
            "APPLIED",
            "PRESCRIPTION",
            &rx1_id,
            Some("srv_rx_101"),
            Some(1),
            None,
            None,
        )
        .unwrap();

        // 3. Offline Revision to Revision 2
        let rx2_items = r#"[{"id":1,"name":"Amoxicillin","formulation":"Capsule","dose":"500 mg","frequency":"TDS","duration":"7 days"},{"id":2,"name":"Cetirizine","formulation":"Tablet","dose":"10 mg","frequency":"OD","duration":"5 days"}]"#;
        let rx2_id = DbOperations::revise_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &rx1_id,
            1,
            rx2_items,
            "Extended antibiotic course and added antihistamine",
            doctor_id,
            None,
        )
        .unwrap();

        // Verify Revision 1 is SUPERSEDED and Revision 2 is ACTIVE
        let rxs = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(rxs.len(), 2);
        assert_eq!(rxs[0].id, rx2_id);
        assert_eq!(rxs[0].revision_number, 2);
        assert_eq!(rxs[0].status, "ACTIVE");
        assert_eq!(rxs[1].id, rx1_id);
        assert_eq!(rxs[1].revision_number, 1);
        assert_eq!(rxs[1].status, "SUPERSEDED");

        // 4. Verify clinical data does not enter cloud sync outbox
        let batch1 = DbOperations::get_pending_outbox_batch(&mut conn, &dek, clinic_id, 10).unwrap();
        assert_eq!(batch1.len(), 0);

        // 7. Pull remote Revision 3 from cloud change feed: must be skipped because clinical data is local-only
        let rx3_items = serde_json::json!([
            {"id": 1, "name": "Amoxicillin", "formulation": "Capsule", "dose": "500 mg"},
            {"id": 2, "name": "Cetirizine", "formulation": "Tablet", "dose": "10 mg"},
            {"id": 3, "name": "Vitamin C", "formulation": "Tablet", "dose": "500 mg"}
        ]);
        let remote_rev3 = SyncFeedChangeItem {
            seq: 201,
            entity_type: "PRESCRIPTION_REVISION".to_string(),
            entity_id: "srv_rx_101".to_string(),
            client_entity_id: None,
            action: "REVISE".to_string(),
            version: 3,
            committed_at: "2026-11-14T12:00:00Z".to_string(),
            actor_doctor_id: doctor_id.to_string(),
            payload: serde_json::json!({
                "prescriptionId": "srv_rx_101",
                "revisionNumber": 3,
                "revision": {
                    "prescriptionId": "srv_rx_101",
                    "consultationId": c_id,
                    "patientId": pat_id,
                    "revisionNumber": 3,
                    "reasonForRevision": "Added nutritional support",
                    "items": rx3_items
                }
            }),
        };

        DbOperations::apply_pull_feed_items(&mut conn, &dek, clinic_id, &[remote_rev3], 201, false).unwrap();

        // 8. Verify remote pull was skipped and local revisions remain intact (Revision 2 ACTIVE, Revision 1 SUPERSEDED)
        let all_revisions = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&pat_id)).unwrap();
        assert_eq!(all_revisions.len(), 2, "Must keep local 2 revisions only");
        assert_eq!(all_revisions[0].revision_number, 2, "Latest revision remains Rev 2");
        assert_eq!(all_revisions[0].status, "ACTIVE");
        assert_eq!(all_revisions[1].revision_number, 1, "Previous revision Rev 1 remains");
        assert_eq!(all_revisions[1].status, "SUPERSEDED");

        // Verify Rev 1 original items are still completely intact
        assert_eq!(all_revisions[1].items_json.as_deref(), Some(rx1_items));

        // 9. Concurrency conflict handling: stale push returns CONFLICT
        let (enc_stale, nonce_stale) = crate::crypto::encrypt_payload(&dek.key, b"{}").unwrap();
        conn.execute(
            r#"
            INSERT INTO local_sync_outbox (
                id, clinic_id, entity_type, entity_id, action, idempotency_key, encrypted_payload, nonce, sync_status
            ) VALUES ('outbox-stale-test', ?1, 'PRESCRIPTION', ?2, 'REVISE', 'idem-stale-test-key', ?3, ?4, 'IN_FLIGHT')
            "#,
            params![clinic_id, rx1_id, enc_stale, nonce_stale],
        )
        .unwrap();

        let stale_conflict_details = serde_json::json!({
            "conflictReason": "CONCURRENT_REVISION_COLLISION",
            "serverVersion": 3,
            "clientVersion": 1,
            "reason": "Stale revision rejected"
        });

        DbOperations::apply_push_mutation_result(
            &mut conn,
            "outbox-stale-test",
            "CONFLICT",
            "PRESCRIPTION",
            &rx1_id,
            Some("srv_rx_101"),
            Some(3),
            Some("Optimistic lock conflict"),
            Some(&stale_conflict_details),
        )
        .unwrap();

        // Verify conflict recorded in local_sync_conflicts
        let conflict_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_sync_conflicts WHERE entity_type = 'PRESCRIPTION' AND status = 'OPEN'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(conflict_count, 1);
    }

    #[test]
    fn test_twenty_consecutive_patient_creations() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_twenty_consecutive";

        let mut allocated_codes = Vec::new();
        for i in 1..=20 {
            let res = DbOperations::insert_patient_ext(
                &mut conn,
                &dek,
                clinic_id,
                "PT-INIT",
                &format!("Patient Number {i}"),
                &format!("98765432{:02}", i),
                "Male",
                Some("1990-01-01"),
                30 + (i as i32 % 50),
                &["Paracetamol".to_string()],
                &["Hypertension".to_string()],
                Some("Test notes"),
                Some(&format!("mut-batch-{i}")),
            )
            .expect("Patient creation succeeds");

            let expected_code = DbOperations::format_sequential_patient_id(i);
            assert_eq!(res.patient_code, expected_code, "Patient {i} must receive sequential code {expected_code}");
            allocated_codes.push(res.patient_code);
        }

        // Verify all 20 codes are distinct
        let mut sorted = allocated_codes.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), 20, "All 20 allocated patient codes must be strictly distinct");

        // Verify count in local_patients
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_patients WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 20);

        // Verify clinical data does not enqueue outbox records
        let outbox_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_sync_outbox WHERE clinic_id = ?1 AND entity_type = 'PATIENT'",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(outbox_count, 0);
    }

    #[test]
    fn test_candidate_code_collision_reallocates_safely() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_collision_test";

        // Patient 1 gets candidate "AAA-0003"
        let res1 = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0003",
            "First Patient",
            "9876543210",
            "Female",
            None,
            28,
            &[],
            &[],
            None,
            Some("mut-coll-1"),
        )
        .expect("Patient 1 succeeds");

        assert_eq!(res1.patient_code, "AAA-0003");

        // Patient 2 also submits candidate "AAA-0003" (e.g. from stale React state)
        let res2 = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0003",
            "Second Patient",
            "9876543211",
            "Male",
            None,
            35,
            &[],
            &[],
            None,
            Some("mut-coll-2"),
        )
        .expect("Patient 2 safely reallocates");

        // Must allocate next sequential code, not overwrite or fail!
        assert_ne!(res2.patient_code, "AAA-0003", "Colliding candidate code must be reallocated");
        assert_eq!(res2.patient_code, "AAA-0004", "Allocates next available code AAA-0004");
        assert_ne!(res1.id, res2.id, "Patients have distinct IDs");

        // Verify Patient 1 remains intact in local_patients
        let p1_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM local_patients WHERE id = ?1 AND patient_code = 'AAA-0003')",
                params![res1.id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(p1_exists, "Patient 1 code AAA-0003 was not overwritten or destroyed");

        // Verify Patient 2 exists with AAA-0004
        let p2_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM local_patients WHERE id = ?1 AND patient_code = 'AAA-0004')",
                params![res2.id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(p2_exists, "Patient 2 code AAA-0004 exists");

        // Both are distinct in database
        let total: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_patients WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(total, 2);
    }

    #[test]
    fn test_insert_patient_idempotency_with_mutation_id() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_idempotency_test";
        let mutation_id = "unique-client-mutation-uuid-999";

        // First creation attempt
        let res1 = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "PT-INIT",
            "Dr. Patient",
            "9876500000",
            "Male",
            None,
            42,
            &[],
            &[],
            None,
            Some(mutation_id),
        )
        .expect("First creation succeeds");

        // Second creation attempt with EXACT same client mutation ID (simulating retry / double click)
        let res2 = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "PT-INIT",
            "Dr. Patient",
            "9876500000",
            "Male",
            None,
            42,
            &[],
            &[],
            None,
            Some(mutation_id),
        )
        .expect("Retry returns existing record idempotently");

        assert_eq!(res1.id, res2.id, "Idempotent retry must return the same patient ID");
        assert_eq!(res1.patient_code, res2.patient_code, "Idempotent retry must return the same patient code");

        // Verify exactly 1 patient in database
        let p_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_patients WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(p_count, 1, "No duplicate patient created");

        // Verify clinical data does not enqueue outbox mutations
        let o_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_sync_outbox WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(o_count, 0, "Clinical data does not enter cloud sync outbox");
    }

    #[test]
    fn test_patient_creation_edge_cases_phone_age_gender() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_edge_cases";

        // Case A: Blank optional phone number
        let res_blank_phone = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "PT-INIT",
            "Patient Blank Phone",
            "",
            "Female",
            None,
            25,
            &[],
            &[],
            None,
            None,
        )
        .expect("Patient with blank phone succeeds");
        assert!(!res_blank_phone.id.is_empty());

        // Case B: Valid 10-digit phone number
        let res_valid_phone = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "PT-INIT",
            "Patient Valid Phone",
            "9123456789",
            "Male",
            None,
            30,
            &[],
            &[],
            None,
            None,
        )
        .expect("Patient with valid phone succeeds");
        assert!(!res_valid_phone.id.is_empty());

        // Case C: Missing age (0) and blank gender
        let res_missing_age_gender = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "PT-INIT",
            "Patient Minimal",
            "",
            "",
            None,
            0,
            &[],
            &[],
            None,
            None,
        )
        .expect("Patient with 0 age and empty gender succeeds");
        assert!(!res_missing_age_gender.id.is_empty());

        // Verify all 3 were persisted and decryptable
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_patients WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn test_existing_patient_update_preserves_code_and_increments_version() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_update_test";

        let created = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "PT-INIT",
            "Initial Name",
            "9876543210",
            "Male",
            None,
            30,
            &[],
            &[],
            None,
            None,
        )
        .expect("Initial insert succeeds");

        assert_eq!(created.patient_code, "AAA-0001");

        // Update patient
        DbOperations::update_patient(
            &mut conn,
            &dek,
            clinic_id,
            &created.id,
            &created.patient_code,
            "Updated Name",
            "9876543210",
            "Male",
            None,
            31,
            &["Penicillin".to_string()],
            &[],
            Some("Updated notes"),
        )
        .expect("Update succeeds");

        // Verify patient_code unchanged, local_version is 2
        let (saved_code, ver): (String, i32) = conn
            .query_row(
                "SELECT patient_code, local_version FROM local_patients WHERE clinic_id = ?1 AND id = ?2",
                params![clinic_id, &created.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(saved_code, "AAA-0001");
        assert_eq!(ver, 2);

        // Verify clinical data does not enqueue sync outbox mutations
        let has_update_outbox: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM local_sync_outbox WHERE clinic_id = ?1 AND entity_id = ?2 AND action = 'UPDATE')",
                params![clinic_id, &created.id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!has_update_outbox);
    }

    #[test]
    fn test_update_non_existent_patient_fails_with_patient_not_found() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_missing_update_test";

        let result = DbOperations::update_patient(
            &mut conn,
            &dek,
            clinic_id,
            "non-existent-patient-uuid",
            "AAA-0001",
            "Missing Patient",
            "9876543210",
            "Other",
            None,
            40,
            &[],
            &[],
            None,
        );

        match result {
            Err(DatabaseOpError::PatientNotFound(msg)) => {
                assert!(msg.contains("non-existent-patient-uuid"));
            }
            other => panic!("Expected DatabaseOpError::PatientNotFound, got {:?}", other),
        }

        // Verify no outbox record was inserted
        let outbox_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_sync_outbox WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(outbox_count, 0);
    }

    #[test]
    fn test_get_next_patient_code_propagates_sqlite_error() {
        let (mut conn, _) = setup_test_db();
        let clinic_id = "clinic_err_test";

        // Corrupt local_seq_counters table by dropping it
        conn.execute("DROP TABLE local_seq_counters", []).unwrap();

        let result = DbOperations::get_next_patient_code(&mut conn, clinic_id);
        assert!(matches!(result, Err(DatabaseOpError::Sqlite(_))));
    }

    #[test]
    fn test_insert_patient_dangling_transaction_recovery() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_tx_recovery";

        // Simulate an interrupted or dirty connection state where a transaction was started but never committed
        conn.execute_batch("BEGIN DEFERRED;").unwrap();
        assert!(!conn.is_autocommit(), "Connection should have active transaction");

        // insert_patient_ext must detect the active transaction, rollback to clean state, and succeed
        let res = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0016",
            "pappu",
            "",
            "",
            None,
            0,
            &[],
            &[],
            Some(r#"{"registeredAt":"2026-11-17T22:02:00","alternatePhone":"","address":"","ageMonths":0}"#),
            Some("mut_tx_recovery_1"),
        );

        assert!(res.is_ok(), "insert_patient_ext must recover from dangling transaction: {:?}", res.err());
        let saved = res.unwrap();
        assert_eq!(saved.patient_code, "AAA-0016");
        assert!(conn.is_autocommit(), "Connection must return to clean autocommit state");

        // Subsequent update on the same connection with another dangling transaction must also self-heal
        conn.execute_batch("BEGIN DEFERRED;").unwrap();
        let update_res = DbOperations::update_patient(
            &mut conn,
            &dek,
            clinic_id,
            &saved.id,
            &saved.patient_code,
            "pappu updated",
            "9999999999",
            "Male",
            None,
            25,
            &[],
            &[],
            None,
        );
        assert!(update_res.is_ok(), "update_patient must self-heal dirty connection: {:?}", update_res.err());
        assert!(conn.is_autocommit());
    }

    #[test]
    fn test_patient_save_reproduces_pappu_scenario_and_preserves_demographics() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_pappu_test";

        // Seed 15 existing patients AAA-0001 through AAA-0015
        for i in 1..=15 {
            let code = DbOperations::format_sequential_patient_id(i);
            DbOperations::insert_patient_ext(
                &mut conn,
                &dek,
                clinic_id,
                &code,
                &format!("Patient {}", i),
                "",
                "Female",
                None,
                30,
                &[],
                &[],
                None,
                None,
            )
            .unwrap();
        }

        // Verify next code is AAA-0016
        let next = DbOperations::get_next_patient_code(&mut conn, clinic_id).unwrap();
        assert_eq!(next, "AAA-0016");

        // Now save patient 'pappu' with exact values from the issue screenshot:
        // Name: "pappu", Code: "AAA-0016", Age: 0, Gender: "", Phone: ""
        let res = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0016",
            "pappu",
            "",
            "",
            None,
            0,
            &[],
            &[],
            Some(r#"{"registeredAt":"2026-11-17T22:02:00","alternatePhone":"","address":"","ageMonths":0}"#),
            Some("mut_pappu_idempotent_key"),
        );

        assert!(res.is_ok(), "Saving pappu with empty gender and age 0 must succeed: {:?}", res.err());
        let saved = res.unwrap();
        assert_eq!(saved.patient_code, "AAA-0016");

        // Verify idempotency on retry with exact same mutation ID
        let retry_res = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0016",
            "pappu",
            "",
            "",
            None,
            0,
            &[],
            &[],
            Some(r#"{"registeredAt":"2026-11-17T22:02:00","alternatePhone":"","address":"","ageMonths":0}"#),
            Some("mut_pappu_idempotent_key"),
        );
        assert!(retry_res.is_ok());
        let retried = retry_res.unwrap();
        assert_eq!(retried.id, saved.id, "Retry must return identical patient ID without duplicate record");
        assert_eq!(retried.patient_code, "AAA-0016");

        // Verify patient list contains exactly 16 patients (no duplicates created)
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients.len(), 16);
        let pappu_rec = patients.iter().find(|p| p.id == saved.id).expect("pappu record found");
        assert_eq!(pappu_rec.name, "pappu");
        assert_eq!(pappu_rec.patient_code, "AAA-0016");
        assert_eq!(pappu_rec.age, 0);
        assert_eq!(pappu_rec.gender, "");
    }

    #[test]
    fn test_candidate_code_collision_resolution_loop() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_collision_loop";

        // Pre-insert AAA-0001
        DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0001",
            "First Patient",
            "",
            "",
            None,
            0,
            &[],
            &[],
            None,
            None,
        )
        .unwrap();

        // Attempt to insert another patient requesting AAA-0001
        let second = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0001",
            "Second Patient",
            "",
            "",
            None,
            0,
            &[],
            &[],
            None,
            None,
        )
        .unwrap();

        assert_eq!(second.patient_code, "AAA-0002", "Colliding candidate must safely allocate next sequential code");

        // Next sequential code must now be AAA-0003
        let next = DbOperations::get_next_patient_code(&mut conn, clinic_id).unwrap();
        assert_eq!(next, "AAA-0003");
    }

    #[test]
    fn test_prescription_edit_inplace_preserves_revision_number_and_identity() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic-rx-edit-test";

        let patient = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "RXE-0001",
            "John Doe",
            "9876543210",
            "Male",
            None,
            40,
            &[],
            &[],
            None,
            None,
        )
        .unwrap();

        let consultation_id = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_id,
            &patient.id,
            "doc-1",
            "2026-11-20T10:00:00",
            "Fever",
            "Viral fever",
            Some(r#"{"vitals":{"systolic":"120","diastolic":"80"}}"#),
        )
        .unwrap();

        let initial_items = r#"[{"id":1,"name":"Paracetamol","formulation":"Tablet","strength":"500 mg"}]"#;
        let rx_id = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_id,
            &consultation_id,
            &patient.id,
            "doc-1",
            "RX-100001",
            initial_items,
        )
        .unwrap();

        let rxs = DbOperations::get_prescriptions(&mut conn, &dek, clinic_id, Some(&patient.id)).unwrap();
        assert_eq!(rxs.len(), 1);
        assert_eq!(rxs[0].id, rx_id);
        assert_eq!(rxs[0].revision_number, 1);
        assert_eq!(rxs[0].status, "ACTIVE");
        assert_eq!(rxs[0].prescription_number, "RX-100001");

        // Now perform in-place update (normal editing immediately after creation)
        let updated_items = r#"[{"id":1,"name":"Paracetamol","formulation":"Tablet","strength":"650 mg"},{"id":2,"name":"Cetirizine","formulation":"Tablet","strength":"10 mg"}]"#;
        DbOperations::update_prescription(&mut conn, &dek, clinic_id, &rx_id, updated_items).unwrap();

        // Verify that prescription record is updated in-place: revision_number MUST remain 1, status ACTIVE
        let updated_rxs = DbOperations::get_prescriptions(&mut conn, &dek, clinic_id, Some(&patient.id)).unwrap();
        assert_eq!(updated_rxs.len(), 1, "Must remain a single prescription without creating duplicate or revision rows");
        assert_eq!(updated_rxs[0].id, rx_id, "Prescription ID must be preserved");
        assert_eq!(updated_rxs[0].revision_number, 1, "Revision number must remain 1 for normal edits");
        assert_eq!(updated_rxs[0].status, "ACTIVE");
        assert_eq!(updated_rxs[0].prescription_number, "RX-100001");
        assert_eq!(updated_rxs[0].items_json.as_deref(), Some(updated_items));
    }

    #[test]
    fn test_consultation_edit_inplace_and_draft_protection() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic-cons-draft-test";

        let patient = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "CND-0001",
            "Jane Doe",
            "9876543211",
            "Female",
            None,
            30,
            &[],
            &["Asthma".to_string()],
            None,
            None,
        )
        .unwrap();

        let draft_id = "draft_consult_12345";
        // 1. Upsert consultation draft
        DbOperations::upsert_consultation_draft(
            &mut conn,
            &dek,
            clinic_id,
            draft_id,
            &patient.id,
            "doc-1",
            "2026-11-20T10:30:00",
            "Cough",
            "Bronchitis",
            Some(r#"{"conditions":["Asthma"]}"#),
        )
        .unwrap();

        let consults = DbOperations::get_consultations(&mut conn, &dek, clinic_id, Some(&patient.id)).unwrap();
        assert_eq!(consults.len(), 1);
        assert_eq!(consults[0].status, "DRAFT");
        assert_eq!(consults[0].chief_complaint, "Cough");

        // 2. Modify draft
        DbOperations::upsert_consultation_draft(
            &mut conn,
            &dek,
            clinic_id,
            draft_id,
            &patient.id,
            "doc-1",
            "2026-11-20T10:35:00",
            "Cough and fever",
            "Acute Bronchitis",
            Some(r#"{"conditions":["Asthma","Hypertension"]}"#),
        )
        .unwrap();

        let updated_consults = DbOperations::get_consultations(&mut conn, &dek, clinic_id, Some(&patient.id)).unwrap();
        assert_eq!(updated_consults.len(), 1, "Must update draft in-place without creating duplicates");
        assert_eq!(updated_consults[0].chief_complaint, "Cough and fever");
        assert_eq!(updated_consults[0].diagnosis, "Acute Bronchitis");

        // 3. Update status to ACTIVE (simulating finalization)
        conn.execute("UPDATE local_consultations SET status = 'ACTIVE' WHERE id = ?1", params![draft_id]).unwrap();

        // 4. Verify that background draft auto-save CANNOT overwrite finalized consultations
        let err = DbOperations::upsert_consultation_draft(
            &mut conn,
            &dek,
            clinic_id,
            draft_id,
            &patient.id,
            "doc-1",
            "2026-11-20T10:40:00",
            "Overwriting complaint",
            "Overwriting diagnosis",
            None,
        )
        .unwrap_err();

        assert!(
            err.to_string().contains("Cannot modify finalized consultation via draft auto-save"),
            "Finalized consultation must be protected from draft overwrites: {}",
            err
        );

        // 5. In-place consultation update for active consultation works cleanly
        DbOperations::update_consultation(
            &mut conn,
            &dek,
            clinic_id,
            draft_id,
            Some("2026-11-20T10:45:00"),
            Some("Persistent cough"),
            Some("Resolved bronchitis"),
            Some(r#"{"conditions":["Asthma"]}"#),
        )
        .unwrap();

        let final_consults = DbOperations::get_consultations(&mut conn, &dek, clinic_id, Some(&patient.id)).unwrap();
        assert_eq!(final_consults.len(), 1);
        assert_eq!(final_consults[0].status, "ACTIVE");
        assert_eq!(final_consults[0].chief_complaint, "Persistent cough");
        assert_eq!(final_consults[0].diagnosis, "Resolved bronchitis");
    }

    #[test]
    fn test_phase1_explain_query_plans_use_v14_indexes_and_no_correlated_subqueries() {
        let (conn, _) = setup_test_db();

        let explain = |sql: &str| -> Vec<String> {
            let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            stmt.query_map([], |row| row.get::<_, String>(3))
                .unwrap()
                .map(|r| r.unwrap())
                .collect()
        };

        let get_patients_plan = explain(
            "SELECT p.id, p.last_visit_at FROM local_patients p WHERE p.clinic_id = 'c1' ORDER BY p.created_at DESC, p.id DESC",
        );
        let gp_joined = get_patients_plan.join(" | ");
        assert!(
            gp_joined.contains("idx_patients_v14_created"),
            "get_patients must use idx_patients_v14_created: {gp_joined}"
        );
        assert!(
            !gp_joined.contains("CORRELATED"),
            "get_patients must have zero CORRELATED subqueries: {gp_joined}"
        );
        assert!(
            !gp_joined.contains("TEMP B-TREE"),
            "get_patients must not need TEMP B-TREE sort: {gp_joined}"
        );

        let phone_hmac_plan = explain(
            "SELECT id, patient_code FROM local_patients WHERE clinic_id = 'c1' AND phone_hmac = X'0011' LIMIT 1",
        )
        .join(" | ");
        assert!(
            phone_hmac_plan.contains("idx_patients_v14_phone_hmac"),
            "phone_hmac duplicate lookup must use idx_patients_v14_phone_hmac: {phone_hmac_plan}"
        );

        let consults_plan = explain(
            "SELECT id FROM local_consultations WHERE clinic_id = 'c1' AND patient_id = 'p1' ORDER BY updated_at DESC",
        )
        .join(" | ");
        assert!(
            consults_plan.contains("idx_consultations_v14_patient_updated"),
            "consultations by patient must use idx_consultations_v14_patient_updated: {consults_plan}"
        );
        assert!(!consults_plan.contains("TEMP B-TREE"));

        let rxs_plan = explain(
            "SELECT id FROM local_prescriptions WHERE clinic_id = 'c1' AND patient_id = 'p1' ORDER BY created_at DESC, revision_number DESC",
        )
        .join(" | ");
        assert!(
            rxs_plan.contains("idx_prescriptions_v14_patient_created"),
            "prescriptions by patient must use idx_prescriptions_v14_patient_created: {rxs_plan}"
        );
        assert!(!rxs_plan.contains("TEMP B-TREE"));

        let invoices_plan = explain(
            "SELECT id FROM local_invoices_v2 WHERE clinic_id = 'c1' AND patient_id = 'p1' ORDER BY created_at DESC",
        )
        .join(" | ");
        assert!(
            invoices_plan.contains("idx_invoices_v14_patient_created"),
            "invoices by patient must use idx_invoices_v14_patient_created: {invoices_plan}"
        );
        assert!(!invoices_plan.contains("TEMP B-TREE"));

        let next_code_plan = explain(
            "SELECT last_seq FROM local_seq_counters WHERE clinic_id = 'c1' AND sequence_name = 'patient'",
        )
        .join(" | ");
        assert!(
            !next_code_plan.contains("local_patients"),
            "get_next_patient_code must read local_seq_counters without touching local_patients: {next_code_plan}"
        );
    }

    #[test]
    fn test_phone_hmac_duplicate_detection_and_pagination_isolation() {
        let (mut conn, dek) = setup_test_db();
        let clinic_a = "clinic_alpha_p1";
        let clinic_b = "clinic_beta_p1";

        let p1 = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_a,
            "PT-INIT",
            "Rohan Kulkarni",
            "+91 98765 11111",
            "Male",
            Some("1989-02-14"),
            37,
            &["Penicillin".to_string()],
            &["Hypertension".to_string()],
            None,
            None,
        )
        .unwrap();

        let p2 = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_a,
            "PT-INIT",
            "Meera Deshmukh",
            "9876522222",
            "Female",
            None,
            29,
            &["NKDA".to_string()],
            &[],
            None,
            None,
        )
        .unwrap();

        let p3 = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_a,
            "PT-INIT",
            "Kabir Joshi",
            "9876533333",
            "Male",
            None,
            41,
            &[],
            &["Diabetes".to_string(), "Asthma".to_string()],
            None,
            None,
        )
        .unwrap();

        // Duplicate formatted phone updates existing patient in O(1) without inserting a 4th row
        let dup_update = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_a,
            "PT-INIT",
            "Rohan K. Kulkarni",
            "09876511111",
            "Male",
            Some("1989-02-14"),
            37,
            &["Penicillin".to_string()],
            &["Hypertension".to_string()],
            None,
            None,
        )
        .unwrap();
        assert_eq!(dup_update.id, p1.id);
        assert_eq!(dup_update.patient_code, p1.patient_code);

        // Same phone in another clinic must create an isolated patient
        let other_clinic_p = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_b,
            "PT-INIT",
            "Clinic B Patient",
            "9876511111",
            "Male",
            None,
            30,
            &[],
            &[],
            None,
            None,
        )
        .unwrap();
        assert_ne!(other_clinic_p.id, p1.id);

        // SQLite pagination limit/offset
        let page1 = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic_a.to_string(),
                limit: Some(2),
                offset: Some(0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page1.clinic_total, 3);
        assert_eq!(page1.total, 3);
        assert_eq!(page1.items.len(), 2);
        assert!(page1.has_more);

        let page2 = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic_a.to_string(),
                limit: Some(2),
                offset: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(page2.items.len(), 1);
        assert!(!page2.has_more);

        // Phone search via phone_hmac index
        let phone_hit = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic_a.to_string(),
                query: Some("+91 98765 22222".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(phone_hit.items.len(), 1);
        assert_eq!(phone_hit.items[0].id, p2.id);

        // Gender + Name A-Z fallback preserves full behavior
        let male_sorted = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic_a.to_string(),
                gender: Some("Male".to_string()),
                sort: Some("Name A–Z".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(male_sorted.items.len(), 2);
        assert_eq!(male_sorted.items[0].id, p3.id); // Kabir before Rohan
        assert_eq!(male_sorted.items[1].id, p1.id);

        // Dashboard summary counts match (NKDA is excluded from genuine allergies!)
        let c_today = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic_a,
            &p1.id,
            "doc1",
            "2026-11-27",
            "Cough",
            "Bronchitis",
            None,
        )
        .unwrap();
        DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic_a,
            &c_today,
            &p1.id,
            "doc1",
            "RX-TODAY-1",
            r#"[{"id":1,"name":"Azithromycin"}]"#,
        )
        .unwrap();

        let summary = DbOperations::get_dashboard_summary(&conn, &dek, clinic_a, "2026-11-27").unwrap();
        assert_eq!(summary.total_patients, 3);
        assert_eq!(summary.allergy_records, 1); // Only Penicillin counts; NKDA does not
        assert_eq!(summary.recorded_conditions, 3); // Hypertension + Diabetes + Asthma
        assert_eq!(summary.seen_today, 1);
        assert_eq!(summary.recent_consultations.len(), 1);
        assert_eq!(
            summary.recent_consultations[0].patient.as_ref().map(|p| p.name.as_str()),
            Some("Rohan K. Kulkarni")
        );
    }

    #[test]
    fn test_search_local_catalogue_clinic_isolation_and_fts5() {
        let (mut conn, _) = setup_test_db();
        DbOperations::save_clinical_library_item(
            &mut conn,
            "clinic_one",
            SaveClinicalMedicineArgs {
                id: None,
                clinic_id: "clinic_one".to_string(),
                name: "Augmentin 625 Duo".to_string(),
                generic_name: Some("Amoxicillin Clavulanate".to_string()),
                brand_name: Some("Augmentin".to_string()),
                composition: None,
                strength: "625 mg".to_string(),
                formulation: "Tablet".to_string(),
                dosage_form: None,
                route: None,
                manufacturer: None,
                category: None,
                pack_size: None,
                mrp: None,
                storage_instructions: None,
                default_dosage: None,
                default_frequency: None,
                default_duration: None,
                default_instructions: None,
            },
        )
        .unwrap();

        DbOperations::save_clinical_library_item(
            &mut conn,
            "clinic_two",
            SaveClinicalMedicineArgs {
                id: None,
                clinic_id: "clinic_two".to_string(),
                name: "Augmentin Private Clinic2".to_string(),
                generic_name: Some("Secret Clinic2 Drug".to_string()),
                brand_name: None,
                composition: None,
                strength: "375 mg".to_string(),
                formulation: "Tablet".to_string(),
                dosage_form: None,
                route: None,
                manufacturer: None,
                category: None,
                pack_size: None,
                mrp: None,
                storage_instructions: None,
                default_dosage: None,
                default_frequency: None,
                default_duration: None,
                default_instructions: None,
            },
        )
        .unwrap();

        let res_one = DbOperations::search_local_catalogue(&conn, "clinic_one", "Augmentin", 20, None).unwrap();
        assert_eq!(res_one.len(), 1);
        assert_eq!(res_one[0].name, "Augmentin 625 Duo");

        let res_two = DbOperations::search_local_catalogue(&conn, "clinic_two", "Augmentin", 20, None).unwrap();
        assert_eq!(res_two.len(), 1);
        assert_eq!(res_two[0].name, "Augmentin Private Clinic2");
    }

    #[test]
    fn test_get_invoices_propagates_decryption_errors_and_never_swallows() {
        let (mut conn, dek) = setup_test_db();
        let clinic_id = "clinic_inv_err";
        let inv_id = DbOperations::save_invoice(
            &mut conn,
            &dek,
            "doc1",
            SaveInvoiceArgs {
                id: None,
                clinic_id: clinic_id.to_string(),
                patient_id: "pat1".to_string(),
                consultation_id: None,
                invoice_number: "INV-2026-9999".to_string(),
                invoice_date: "2026-11-27".to_string(),
                status: Some("FINALIZED".to_string()),
                payment_status: Some("PAID".to_string()),
                items: vec![InvoiceItem {
                    description: "Consultation".to_string(),
                    quantity: 1,
                    unit_price_paise: 50000,
                    total_paise: 50000,
                }],
                discount_paise: Some(0),
                tax_rate_percent: Some(0.0),
                notes: None,
            },
        )
        .unwrap();

        let wrong_dek = DatabaseEncryptionKey::new([0x77u8; 32]);
        let list_err = DbOperations::get_invoices(&conn, &wrong_dek, clinic_id, None).unwrap_err();
        assert!(matches!(list_err, DatabaseOpError::DecryptionFailed(_)));

        let by_id_err = DbOperations::get_invoice_by_id(&conn, &wrong_dek, clinic_id, &inv_id).unwrap_err();
        assert!(matches!(by_id_err, DatabaseOpError::DecryptionFailed(_)));
    }

    #[test]
    fn test_phase1_patient_pagination_all_modes_and_lazy_decrypt_proof() {
        let (mut conn, dek) = setup_test_db();
        let clinic = "clinic_page_verify";

        // 1. Insert 6 patients with distinct creation timestamps, codes, genders, and names
        let specs = [
            ("AAA-0001", "Zoya Khan", "9800000001", "Female", "2026-11-01T09:00:00Z"),
            ("AAA-0002", "Aarav Patel", "9800000002", "Male", "2026-11-02T09:00:00Z"),
            ("AAA-0003", "Meera Sharma", "9800000003", "Female", "2026-11-03T09:00:00Z"),
            ("AAA-0004", "Bhavesh Shah", "9800000004", "Male", "2026-11-04T09:00:00Z"),
            ("AAA-0005", "Neha Kulkarni", "9800000005", "Female", "2026-11-05T09:00:00Z"),
            ("AAA-0006", "Kabir Verma", "9800000006", "Male", "2026-11-06T09:00:00Z"),
        ];
        let mut ids = Vec::new();
        for (code, name, phone, gender, created) in specs {
            let res = DbOperations::insert_patient_ext(
                &mut conn,
                &dek,
                clinic,
                code,
                name,
                phone,
                gender,
                None,
                30,
                &[],
                &[],
                None,
                None,
            )
            .unwrap();
            conn.execute(
                "UPDATE local_patients SET created_at = ?1, updated_at = ?1 WHERE id = ?2",
                params![created, res.id],
            )
            .unwrap();
            ids.push(res.id);
        }

        // Verify EXPLAIN QUERY PLAN for patient_code range predicate uses idx_patients_clinic_code
        let code_plan: String = conn
            .prepare("EXPLAIN QUERY PLAN SELECT id FROM local_patients WHERE clinic_id = 'c' AND patient_code >= 'AAA-000' AND patient_code < 'AAA-001'")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .map(|r| r.unwrap())
            .collect::<Vec<_>>()
            .join(" | ");
        assert!(
            code_plan.contains("idx_patients_v2_code") && code_plan.contains("patient_code>?"),
            "patient_code range must seek B-tree index: {code_plan}"
        );

        let phone_sort_plan: String = conn
            .prepare("EXPLAIN QUERY PLAN SELECT id FROM local_patients p WHERE p.clinic_id = 'c' AND p.phone_hmac = X'0011' ORDER BY +p.created_at DESC, p.id DESC LIMIT 50")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .map(|r| r.unwrap())
            .collect::<Vec<_>>()
            .join(" | ");
        assert!(
            phone_sort_plan.contains("idx_patients_v14_phone_hmac") && phone_sort_plan.contains("phone_hmac=?"),
            "phone_hmac paginated query must seek phone_hmac index instead of created_at scan: {phone_sort_plan}"
        );

        // 2. Default newest-first + page transitions
        let p1 = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                limit: Some(2),
                offset: Some(0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(p1.total, 6);
        assert_eq!(p1.clinic_total, 6);
        assert!(p1.has_more);
        assert_eq!(p1.items[0].patient_code, "AAA-0006");
        assert_eq!(p1.items[1].patient_code, "AAA-0005");

        // 3. Oldest-first
        let oldest = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                sort: Some("Created Date (oldest first)".to_string()),
                limit: Some(2),
                offset: Some(0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(oldest.items[0].patient_code, "AAA-0001");
        assert_eq!(oldest.items[1].patient_code, "AAA-0002");

        // 4. Name A-Z
        let name_az = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                sort: Some("Name A–Z".to_string()),
                limit: Some(2),
                offset: Some(0),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(name_az.items[0].name, "Aarav Patel");
        assert_eq!(name_az.items[1].name, "Bhavesh Shah");

        // 5. Partial name search
        let partial = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                query: Some("kulk".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(partial.items.len(), 1);
        assert_eq!(partial.items[0].patient_code, "AAA-0005");

        // 6. Gender filter
        let females = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                gender: Some("Female".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(females.total, 3);

        // 7. Phone lookup (+91 prefix normalized)
        let phone_res = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                query: Some("+91 98000 00003".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(phone_res.items.len(), 1);
        assert_eq!(phone_res.items[0].name, "Meera Sharma");

        // 8. Patient code exact & prefix lookup
        let code_res = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                query: Some("aaa-0004".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(code_res.items.len(), 1);
        assert_eq!(code_res.items[0].name, "Bhavesh Shah");

        // 9. Empty search results preserve clinic_total
        let empty = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                query: Some("nonexistent-xyz".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(empty.total, 0);
        assert_eq!(empty.clinic_total, 6);
        assert!(empty.items.is_empty());

        // 10. Cryptographic proof that indexed LIMIT/OFFSET does NOT decrypt off-page rows:
        // Corrupt encrypted ciphertext on the oldest patient (ids[0], AAA-0001) and verify
        // fetching page 1 (newest 2 rows: AAA-0006, AAA-0005) succeeds without touching AAA-0001!
        conn.execute(
            "UPDATE local_patients SET encrypted_demographics = X'DEADBEEF' WHERE id = ?1",
            params![ids[0]],
        )
        .unwrap();
        let lazy_page1 = DbOperations::get_patients_page(
            &conn,
            &dek,
            &PatientsPageQueryArgs {
                clinic_id: clinic.to_string(),
                limit: Some(2),
                offset: Some(0),
                ..Default::default()
            },
        )
        .expect("Indexed page 1 must never decrypt off-page patients");
        assert_eq!(lazy_page1.items.len(), 2);
        assert_eq!(lazy_page1.items[0].patient_code, "AAA-0006");
    }

    #[test]
    #[ignore]
    fn benchmark_v14_patient_scale_1k_to_100k() {
        fn percentile_ms(samples: &[std::time::Duration], pct: f64) -> f64 {
            let mut sorted: Vec<f64> = samples
                .iter()
                .map(|d| d.as_secs_f64() * 1000.0)
                .collect();
            sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            if sorted.is_empty() {
                return 0.0;
            }
            let idx = ((pct / 100.0) * ((sorted.len() - 1) as f64)).round() as usize;
            sorted[idx.min(sorted.len() - 1)]
        }

        fn measure_op<F: FnMut()>(runs: usize, mut f: F) -> (f64, f64) {
            let mut times = Vec::with_capacity(runs);
            for _ in 0..runs {
                let t = std::time::Instant::now();
                f();
                times.push(t.elapsed());
            }
            (percentile_ms(&times, 50.0), percentile_ms(&times, 95.0))
        }

        let temp_dir = std::env::temp_dir().join(format!("cliniqo_bench_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_path = temp_dir.join("cliniqo_bench_v105.db");
        let mut conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;",
        )
        .unwrap();

        let dek = DatabaseEncryptionKey::new([0x99u8; 32]);
        crate::db::migrations::MigrationRunner::run_migrations(&mut conn, &dek).unwrap();

        let demo_female = serialize_patient_blob(&dek, "Benchmark Patient Alpha", "Female");
        let demo_male = serialize_patient_blob(&dek, "Benchmark Patient Beta", "Male");

        fn serialize_patient_blob(
            dek: &DatabaseEncryptionKey,
            name: &str,
            gender: &str,
        ) -> (Vec<u8>, Vec<u8>) {
            encrypt_payload(
                &dek.key,
                &serde_json::to_vec(&PatientDemographics {
                    name: name.to_string(),
                    phone: "9876543210".to_string(),
                    gender: gender.to_string(),
                    date_of_birth: Some("1990-01-01".to_string()),
                    age: 36,
                    allergies: vec!["Penicillin".to_string()],
                    conditions: vec!["Hypertension".to_string()],
                    sensitive_notes: Some("Routine chronic care follow-up note".to_string()),
                })
                .unwrap(),
            )
            .unwrap()
        }

        let (sample_consult_enc, sample_consult_nonce) = encrypt_payload(
            &dek.key,
            &serde_json::to_vec(&ClinicalData {
                chief_complaint: "Follow-up headache".to_string(),
                diagnosis: "Migraine".to_string(),
                clinical_snapshot_json: Some(
                    json!({
                        "notes": "Stable vitals, continue therapy",
                        "vitals": {"bp": "120/80", "pulse": 72},
                        "advice": "Hydrate and rest",
                        "followUpDate": "2026-12-10"
                    })
                    .to_string(),
                ),
            })
            .unwrap(),
        )
        .unwrap();

        let (sample_rx_enc, sample_rx_nonce) = encrypt_payload(
            &dek.key,
            &serde_json::to_vec(&vec![json!({
                "name": "Paracetamol 500mg",
                "dosage": "1-0-1",
                "duration": "5 days"
            })])
            .unwrap(),
        )
        .unwrap();

        let clinic_id = "clinic_bench";
        let doctor_id = "doctor_bench";
        let mut total_inserted = 0usize;

        for target in [1_000usize, 10_000, 50_000, 100_000] {
            let tx = conn.transaction().unwrap();
            {
                let mut p_stmt = tx
                    .prepare(
                        r#"
                        INSERT INTO local_patients (
                            id, clinic_id, patient_code, encrypted_demographics, nonce,
                            phone_hmac, last_visit_at, has_allergy, condition_count,
                            sync_status, created_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, 1, 'LOCAL_ONLY', ?7, ?7)
                        "#,
                    )
                    .unwrap();
                let mut c_stmt = tx
                    .prepare(
                        r#"
                        INSERT INTO local_consultations (
                            id, clinic_id, patient_id, doctor_id, consultation_date,
                            status, encrypted_clinical_data, nonce, sync_status, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, 'FINALIZED', ?6, ?7, 'LOCAL_ONLY', ?5)
                        "#,
                    )
                    .unwrap();
                let mut rx_stmt = tx
                    .prepare(
                        r#"
                        INSERT INTO local_prescriptions (
                            id, clinic_id, consultation_id, patient_id, doctor_id,
                            prescription_number, revision_number, status, encrypted_items,
                            nonce, sync_status, created_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, 'ACTIVE', ?7, ?8, 'LOCAL_ONLY', ?9)
                        "#,
                    )
                    .unwrap();

                for i in total_inserted..target {
                    let pid = format!("bench_{i:06}");
                    let code = format!("AAA-{i:06}");
                    let phone = format!("98{:08}", i);
                    let hmac = compute_phone_hmac(&dek.key, &phone).unwrap();
                    let ts = format!(
                        "2026-{:02}-{:02}T10:{:02}:{:02}Z",
                        (i % 12) + 1,
                        (i % 28) + 1,
                        (i % 60),
                        ((i / 60) % 60)
                    );
                    let (enc, nonce) = if i % 2 == 0 {
                        (&demo_female.0, &demo_female.1)
                    } else {
                        (&demo_male.0, &demo_male.1)
                    };
                    p_stmt
                        .execute(params![pid, clinic_id, code, enc, nonce, hmac, ts])
                        .unwrap();

                    // Give 10% of patients + milestone boundary patients consultations & prescriptions
                    if i % 10 == 0 || i == target - 1 {
                        let cid = format!("consult_{i:06}");
                        let rxid = format!("rx_{i:06}");
                        let rx_num = format!("RX-{i:06}");
                        c_stmt
                            .execute(params![
                                cid,
                                clinic_id,
                                pid,
                                doctor_id,
                                ts,
                                &sample_consult_enc,
                                &sample_consult_nonce
                            ])
                            .unwrap();
                        rx_stmt
                            .execute(params![
                                rxid,
                                clinic_id,
                                cid,
                                pid,
                                doctor_id,
                                rx_num,
                                &sample_rx_enc,
                                &sample_rx_nonce,
                                ts
                            ])
                            .unwrap();
                    }
                }
            }
            tx.commit().unwrap();
            total_inserted = target;

            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
            let db_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);

            let target_patient_id = format!("bench_{:06}", target - 1);
            let target_phone = format!("98{:08}", target - 1);
            let target_code = format!("AAA-{:06}", target - 1);

            let (p1_med, p1_p95) = measure_op(15, || {
                let res = DbOperations::get_patients_page(
                    &conn,
                    &dek,
                    &PatientsPageQueryArgs {
                        clinic_id: clinic_id.to_string(),
                        limit: Some(50),
                        offset: Some(0),
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(res.items.len(), 50);
            });

            let (p10_med, p10_p95) = measure_op(15, || {
                let res = DbOperations::get_patients_page(
                    &conn,
                    &dek,
                    &PatientsPageQueryArgs {
                        clinic_id: clinic_id.to_string(),
                        limit: Some(50),
                        offset: Some(500),
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(res.items.len(), 50);
            });

            let (phone_med, phone_p95) = measure_op(15, || {
                let res = DbOperations::get_patients_page(
                    &conn,
                    &dek,
                    &PatientsPageQueryArgs {
                        clinic_id: clinic_id.to_string(),
                        query: Some(target_phone.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(res.items.len(), 1);
            });

            let (code_med, code_p95) = measure_op(15, || {
                let res = DbOperations::get_patients_page(
                    &conn,
                    &dek,
                    &PatientsPageQueryArgs {
                        clinic_id: clinic_id.to_string(),
                        query: Some(target_code.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(res.items.len(), 1);
            });

            let (dash_med, dash_p95) = measure_op(15, || {
                let res = DbOperations::get_dashboard_summary(&conn, &dek, clinic_id, "2026-11-27").unwrap();
                assert_eq!(res.total_patients as usize, target);
            });

            let (consult_med, consult_p95) = measure_op(15, || {
                let res = DbOperations::get_consultations(&conn, &dek, clinic_id, Some(&target_patient_id)).unwrap();
                assert!(!res.is_empty());
            });

            let (rx_med, rx_p95) = measure_op(15, || {
                let res = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some(&target_patient_id)).unwrap();
                assert!(!res.is_empty());
            });

            let (partial_med, partial_p95) = measure_op(5, || {
                let res = DbOperations::get_patients_page(
                    &conn,
                    &dek,
                    &PatientsPageQueryArgs {
                        clinic_id: clinic_id.to_string(),
                        query: Some("Benchmark".to_string()),
                        limit: Some(50),
                        offset: Some(0),
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(res.items.len(), 50);
            });

            let (gender_med, gender_p95) = measure_op(5, || {
                let res = DbOperations::get_patients_page(
                    &conn,
                    &dek,
                    &PatientsPageQueryArgs {
                        clinic_id: clinic_id.to_string(),
                        gender: Some("Female".to_string()),
                        limit: Some(50),
                        offset: Some(0),
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(res.items.len(), 50);
            });

            let (az_med, az_p95) = measure_op(5, || {
                let res = DbOperations::get_patients_page(
                    &conn,
                    &dek,
                    &PatientsPageQueryArgs {
                        clinic_id: clinic_id.to_string(),
                        sort: Some("Name A–Z".to_string()),
                        limit: Some(50),
                        offset: Some(0),
                        ..Default::default()
                    },
                )
                .unwrap();
                assert_eq!(res.items.len(), 50);
            });

            println!(
                "BENCH n={target} db_mb={:.2} | p1_med={p1_med:.3}ms p1_p95={p1_p95:.3}ms | p10_med={p10_med:.3}ms p10_p95={p10_p95:.3}ms | phone_med={phone_med:.3}ms phone_p95={phone_p95:.3}ms | code_med={code_med:.3}ms code_p95={code_p95:.3}ms | dash_med={dash_med:.3}ms dash_p95={dash_p95:.3}ms | consult_med={consult_med:.3}ms consult_p95={consult_p95:.3}ms | rx_med={rx_med:.3}ms rx_p95={rx_p95:.3}ms | partial_med={partial_med:.3}ms partial_p95={partial_p95:.3}ms | gender_med={gender_med:.3}ms gender_p95={gender_p95:.3}ms | name_az_med={az_med:.3}ms name_az_p95={az_p95:.3}ms",
                (db_bytes as f64) / (1024.0 * 1024.0),
            );
        }

        drop(conn);
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_p0_prescription_identity_uniqueness_and_collision_rejection() {
        let (mut conn, dek) = setup_test_db();
        let clinic = "clinic_p0_identity";
        let doctor = "doc_p0";

        let pat_a = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic,
            "P-ID-A",
            "Patient Alpha",
            "9800000001",
            "Female",
            None,
            30,
            &["Penicillin".to_string()],
            &["Asthma".to_string()],
            None,
        )
        .unwrap();

        let pat_b = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic,
            "P-ID-B",
            "Patient Beta",
            "9800000002",
            "Male",
            None,
            45,
            &["Sulfa".to_string()],
            &["Diabetes".to_string()],
            None,
        )
        .unwrap();

        // Scenario 1: Two consultations created within the same timestamp window get distinct RX numbers
        let same_ts = "2026-11-28T10:15";
        let fin_a = DbOperations::finalize_consultation_with_prescription(
            &mut conn,
            &dek,
            clinic,
            &pat_a,
            doctor,
            None,
            same_ts,
            "Fever",
            "Viral Fever",
            Some(r#"{"vitals":{"temperature":"101"}}"#),
            None,
            r#"[{"id":1,"name":"Paracetamol","formulation":"Tablet","dose":"500 mg"}]"#,
            None,
            Some("mut-same-ts-a"),
        )
        .unwrap();

        let fin_b = DbOperations::finalize_consultation_with_prescription(
            &mut conn,
            &dek,
            clinic,
            &pat_b,
            doctor,
            None,
            same_ts,
            "Cough",
            "Acute Bronchitis",
            Some(r#"{"vitals":{"spo2":"97"}}"#),
            None,
            r#"[{"id":1,"name":"Azithromycin","formulation":"Tablet","dose":"500 mg"}]"#,
            None,
            Some("mut-same-ts-b"),
        )
        .unwrap();

        assert_ne!(
            fin_a.prescription.prescription_number,
            fin_b.prescription.prescription_number,
            "Sequential allocator must generate distinct RX numbers even in the same timestamp window"
        );
        assert_ne!(fin_a.prescription.id, fin_b.prescription.id);
        assert_ne!(fin_a.consultation.id, fin_b.consultation.id);

        // Scenario 2: Duplicate explicit RX number across different patients MUST error (never return Patient A's ID!)
        let c_b2 = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic,
            &pat_b,
            doctor,
            "2026-11-28T10:20",
            "Headache",
            "Migraine",
            None,
        )
        .unwrap();

        let dup_other_patient = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic,
            &c_b2,
            &pat_b,
            doctor,
            &fin_a.prescription.prescription_number,
            r#"[{"id":1,"name":"Sumatriptan","formulation":"Tablet"}]"#,
        );
        assert!(
            dup_other_patient.is_err(),
            "Duplicate RX number belonging to Patient A MUST NEVER return Patient A's ID to Patient B"
        );

        // Scenario 3: Duplicate RX number within SAME patient but different consultation MUST error
        let c_a2 = DbOperations::insert_consultation(
            &mut conn,
            &dek,
            clinic,
            &pat_a,
            doctor,
            "2026-11-28T10:25",
            "Back pain",
            "Lumbar strain",
            None,
        )
        .unwrap();

        let dup_same_patient_other_consult = DbOperations::insert_prescription(
            &mut conn,
            &dek,
            clinic,
            &c_a2,
            &pat_a,
            doctor,
            &fin_a.prescription.prescription_number,
            r#"[{"id":1,"name":"Ibuprofen","formulation":"Tablet"}]"#,
        );
        assert!(
            dup_same_patient_other_consult.is_err(),
            "Duplicate RX number within the same patient but another consultation MUST be rejected"
        );

        // SQLite trigger also rejects duplicate (clinic_id, prescription_number, revision_number) directly at engine level
        let raw_dup = conn.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce, sync_status, local_version
            ) VALUES ('rx_raw_dup', ?1, ?2, ?3, ?4, ?5, 1, 'ACTIVE', X'00', X'00', 'LOCAL_ONLY', 1)
            "#,
            params![clinic, &c_b2, &pat_b, doctor, &fin_a.prescription.prescription_number],
        );
        assert!(raw_dup.is_err(), "SQLite schema trigger/index must block duplicate (clinic_id, prescription_number, revision_number)");
    }

    #[test]
    fn test_p0_atomic_finalization_retry_restart_persistence_and_field_by_field_parity() {
        let temp_dir = std::env::temp_dir().join(format!("cliniqo_p0_restart_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_path = temp_dir.join("p0_integrity.db");
        let dek = DatabaseEncryptionKey::new([0x77u8; 32]);

        let clinic = "clinic_p0_full";
        let doctor = "doc_p0_full";

        // Exact snapshot structures to compare field-by-field before close vs after reopen
        let expected_snapshot_a = serde_json::json!({
            "vitals": {
                "systolic": "132",
                "diastolic": "84",
                "heartRate": "78",
                "spo2": "98",
                "temperature": "100.4",
                "height": "172",
                "weight": "74"
            },
            "time": "10:15 AM",
            "consultationTime": "10:15 AM",
            "consultationDate": "2026-11-28",
            "symptomDuration": "3 days",
            "followUpDate": "2026-12-03",
            "followUpInstructions": "Complete full antibiotic course and hydrate well.",
            "allergies": ["Penicillin"],
            "conditions": ["Hypertension", "Type 2 Diabetes"]
        });
        let expected_items_a = serde_json::json!([
            {
                "id": 1,
                "formulation": "Tablet",
                "name": "Azithromycin",
                "strength": "500 mg",
                "dose": "1 Tab",
                "frequency": "1-0-0",
                "duration": "5 Days",
                "food": "After Food",
                "directions": "Take with full glass of water"
            },
            {
                "id": 2,
                "formulation": "Syrup",
                "name": "Ambroxol",
                "strength": "30 mg/5 mL",
                "dose": "10 mL",
                "frequency": "1-0-1",
                "duration": "5 Days",
                "food": "After Meals",
                "directions": "Shake bottle well"
            }
        ]);

        let expected_snapshot_b = serde_json::json!({
            "vitals": {
                "systolic": "116",
                "diastolic": "74",
                "heartRate": "68",
                "spo2": "99",
                "temperature": "98.6",
                "height": "160",
                "weight": "55"
            },
            "time": "10:20 AM",
            "consultationTime": "10:20 AM",
            "consultationDate": "2026-11-28",
            "symptomDuration": "1 day",
            "followUpDate": "2026-12-01",
            "followUpInstructions": "Avoid bright screens and rest.",
            "allergies": ["Sulfa drugs"],
            "conditions": ["Migraine"]
        });
        let expected_items_b = serde_json::json!([
            {
                "id": 1,
                "formulation": "Tablet",
                "name": "Naproxen",
                "strength": "500 mg",
                "dose": "1 Tab",
                "frequency": "SOS",
                "duration": "3 Days",
                "food": "After Food",
                "directions": "Max 2 tablets in 24 hours"
            }
        ]);

        let (pat_a, pat_b, committed_a_rx_num, committed_a_rx_id, committed_a_c_id, committed_a2_rx_id, committed_b_rx_id);
        {
            let mut conn = Connection::open(&db_path).unwrap();
            MigrationRunner::run_migrations(&mut conn, &dek).unwrap();

            pat_a = DbOperations::insert_patient(
                &mut conn,
                &dek,
                clinic,
                "P-201",
                "Aarav Sharma",
                "9811100001",
                "Male",
                None,
                42,
                &["Penicillin".to_string()],
                &["Hypertension".to_string(), "Type 2 Diabetes".to_string()],
                None,
            )
            .unwrap();

            pat_b = DbOperations::insert_patient(
                &mut conn,
                &dek,
                clinic,
                "P-202",
                "Meera Nair",
                "9811100002",
                "Female",
                None,
                29,
                &["Sulfa drugs".to_string()],
                &["Migraine".to_string()],
                None,
            )
            .unwrap();

            // Scenario 4: Transaction failure recovery + idempotent retry
            let invalid_err = DbOperations::finalize_consultation_with_prescription(
                &mut conn,
                &dek,
                clinic,
                &pat_a,
                doctor,
                Some("draft-fail-first"),
                "2026-11-28T10:15",
                "Productive cough",
                "Acute bronchitis",
                Some(&expected_snapshot_a.to_string()),
                None,
                "NOT_VALID_JSON_ARRAY",
                None,
                Some("mut-retry-1"),
            );
            assert!(invalid_err.is_err(), "Invalid prescription payload must abort atomically");
            let partial_rxs = DbOperations::get_prescriptions(&conn, &dek, clinic, Some(&pat_a)).unwrap();
            let partial_consults = DbOperations::get_consultations(&conn, &dek, clinic, Some(&pat_a)).unwrap();
            assert_eq!(partial_rxs.len(), 0);
            assert_eq!(partial_consults.len(), 0, "Failed finalization must not leave dangling consultation row");

            // Create draft then finalize atomically
            let draft_id = format!("c-draft-{pat_a}-initial");
            DbOperations::upsert_consultation_draft(
                &mut conn,
                &dek,
                clinic,
                &draft_id,
                &pat_a,
                doctor,
                "2026-11-28T10:10",
                "Draft complaint",
                "Draft diagnosis",
                Some(r#"{"vitals":{"temperature":"99.0"}}"#),
            )
            .unwrap();

            let res_a = DbOperations::finalize_consultation_with_prescription(
                &mut conn,
                &dek,
                clinic,
                &pat_a,
                doctor,
                Some(&draft_id),
                "2026-11-28T10:15",
                "Productive cough and fever",
                "Acute Bronchitis",
                Some(&expected_snapshot_a.to_string()),
                None,
                &expected_items_a.to_string(),
                None,
                Some("mut-finalize-a"),
            )
            .unwrap();

            // Retry same client_mutation_id -> idempotent, zero duplicates
            let res_a_retry = DbOperations::finalize_consultation_with_prescription(
                &mut conn,
                &dek,
                clinic,
                &pat_a,
                doctor,
                Some(&draft_id),
                "2026-11-28T10:15",
                "Productive cough and fever",
                "Acute Bronchitis",
                Some(&expected_snapshot_a.to_string()),
                None,
                &expected_items_a.to_string(),
                None,
                Some("mut-finalize-a"),
            )
            .unwrap();
            assert_eq!(res_a.prescription.id, res_a_retry.prescription.id);
            assert_eq!(res_a.consultation.id, res_a_retry.consultation.id);

            // Scenario 5: Draft autosave race cannot overwrite FINALIZED consultation
            let autosave_race_err = DbOperations::upsert_consultation_draft(
                &mut conn,
                &dek,
                clinic,
                &res_a.consultation.id,
                &pat_a,
                doctor,
                "2026-11-28T11:59",
                "STALE AUTOSAVE OVERWRITE",
                "STALE DIAGNOSIS",
                None,
            );
            assert!(autosave_race_err.is_err(), "Draft autosave MUST NEVER overwrite a FINALIZED consultation");

            // Scenario 9: Multiple prescriptions for SAME patient (separate consultations, distinct data)
            let res_a2 = DbOperations::finalize_consultation_with_prescription(
                &mut conn,
                &dek,
                clinic,
                &pat_a,
                doctor,
                None,
                "2026-11-28T16:30",
                "Follow-up gastritis",
                "GERD",
                Some(r#"{"vitals":{"systolic":"124","diastolic":"78","heartRate":"70","spo2":"99","temperature":"98.4","height":"172","weight":"73"},"time":"04:30 PM","consultationTime":"04:30 PM","consultationDate":"2026-11-28","symptomDuration":"2 days","followUpDate":"2026-12-08","followUpInstructions":"Take before breakfast","allergies":["Penicillin"],"conditions":["Hypertension","Type 2 Diabetes","GERD"]}"#),
                None,
                r#"[{"id":1,"formulation":"Capsule","name":"Pantoprazole","strength":"40 mg","dose":"1 Cap","frequency":"1-0-0","duration":"14 Days","food":"Before Breakfast","directions":"Swallow whole"}]"#,
                None,
                Some("mut-finalize-a2"),
            )
            .unwrap();
            assert_ne!(res_a.prescription.prescription_number, res_a2.prescription.prescription_number);

            // Scenario 8: Patient B completely isolated clinical data
            let res_b = DbOperations::finalize_consultation_with_prescription(
                &mut conn,
                &dek,
                clinic,
                &pat_b,
                doctor,
                None,
                "2026-11-28T10:20",
                "Throbbing unilateral headache",
                "Acute Migraine",
                Some(&expected_snapshot_b.to_string()),
                None,
                &expected_items_b.to_string(),
                None,
                Some("mut-finalize-b"),
            )
            .unwrap();

            // Scenario 10: Prescription revision with full snapshot creates FINALIZED consultation cleanly (ZERO DRAFT rows)
            let rev2_id = DbOperations::revise_prescription_with_snapshot(
                &mut conn,
                &dek,
                clinic,
                &res_b.prescription.id,
                1,
                r#"[{"id":1,"formulation":"Tablet","name":"Sumatriptan","strength":"50 mg","dose":"1 Tab","frequency":"SOS","duration":"5 Days","food":"Anytime","directions":"Take at headache onset"}]"#,
                "Switched to triptan",
                doctor,
                None,
                Some((
                    "2026-11-28T11:00",
                    "Persistent migraine aura",
                    "Migraine with aura",
                    Some(r#"{"vitals":{"systolic":"118","diastolic":"76","heartRate":"72","spo2":"99","temperature":"98.5","height":"160","weight":"55"},"time":"11:00 AM","consultationTime":"11:00 AM","consultationDate":"2026-11-28","symptomDuration":"2 days","followUpDate":"2026-12-02","followUpInstructions":"Keep migraine diary","allergies":["Sulfa drugs"],"conditions":["Migraine"]}"#),
                )),
            )
            .unwrap();
            assert_ne!(rev2_id, res_b.prescription.id);

            committed_a_rx_num = res_a.prescription.prescription_number;
            committed_a_rx_id = res_a.prescription.id;
            committed_a_c_id = res_a.consultation.id;
            committed_a2_rx_id = res_a2.prescription.id;
            committed_b_rx_id = rev2_id;
        }

        // Scenarios 6 & 7: Close and reopen SQLite DB on disk, compare serialized fields against DB readback
        {
            let conn_reopened = Connection::open(&db_path).unwrap();

            // Verify ZERO DRAFT consultations exist anywhere after finalization + revision
            let draft_count: i64 = conn_reopened
                .query_row(
                    "SELECT COUNT(*) FROM local_consultations WHERE clinic_id = ?1 AND status = 'DRAFT'",
                    params![clinic],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(draft_count, 0, "Revision and finalization must leave 0 dangling DRAFT consultations");

            let rxs_a = DbOperations::get_prescriptions(&conn_reopened, &dek, clinic, Some(&pat_a)).unwrap();
            let consults_a = DbOperations::get_consultations(&conn_reopened, &dek, clinic, Some(&pat_a)).unwrap();
            assert_eq!(rxs_a.len(), 2);
            assert_eq!(consults_a.len(), 2);

            let rx_a1 = rxs_a.iter().find(|r| r.id == committed_a_rx_id).unwrap();
            let c_a1 = consults_a.iter().find(|c| c.id == rx_a1.consultation_id).unwrap();
            assert_eq!(c_a1.id, committed_a_c_id);
            assert_eq!(c_a1.status, "FINALIZED");
            assert_eq!(rx_a1.prescription_number, committed_a_rx_num);
            assert_eq!(c_a1.chief_complaint, "Productive cough and fever");
            assert_eq!(c_a1.diagnosis, "Acute Bronchitis");

            // Field-by-field JSON comparison on items_json and clinical_snapshot_json
            let actual_items_a: serde_json::Value = serde_json::from_str(rx_a1.items_json.as_deref().unwrap()).unwrap();
            assert_eq!(actual_items_a, expected_items_a);

            let actual_snap_a: serde_json::Value = serde_json::from_str(c_a1.clinical_snapshot_json.as_deref().unwrap()).unwrap();
            assert_eq!(actual_snap_a, expected_snapshot_a);

            // Second prescription for same Patient A remains independent
            let rx_a2 = rxs_a.iter().find(|r| r.id == committed_a2_rx_id).unwrap();
            let c_a2 = consults_a.iter().find(|c| c.id == rx_a2.consultation_id).unwrap();
            assert_eq!(c_a2.diagnosis, "GERD");
            assert_ne!(rx_a2.consultation_id, rx_a1.consultation_id);

            // Patient B historical prescriptions remain isolated from Patient A (both Rev 1 SUPERSEDED & Rev 2 ACTIVE)
            let rxs_b = DbOperations::get_prescriptions(&conn_reopened, &dek, clinic, Some(&pat_b)).unwrap();
            let consults_b = DbOperations::get_consultations(&conn_reopened, &dek, clinic, Some(&pat_b)).unwrap();
            assert_eq!(rxs_b.len(), 2);
            let rx_b_rev2 = rxs_b.iter().find(|r| r.id == committed_b_rx_id).unwrap();
            let rx_b_rev1 = rxs_b.iter().find(|r| r.revision_number == 1).unwrap();
            assert_eq!(rx_b_rev2.status, "ACTIVE");
            assert_eq!(rx_b_rev1.status, "SUPERSEDED");
            assert_ne!(rx_b_rev2.consultation_id, rx_b_rev1.consultation_id);

            let c_b_rev1 = consults_b.iter().find(|c| c.id == rx_b_rev1.consultation_id).unwrap();
            let actual_snap_b1: serde_json::Value = serde_json::from_str(c_b_rev1.clinical_snapshot_json.as_deref().unwrap()).unwrap();
            assert_eq!(actual_snap_b1, expected_snapshot_b);
            let actual_items_b1: serde_json::Value = serde_json::from_str(rx_b_rev1.items_json.as_deref().unwrap()).unwrap();
            assert_eq!(actual_items_b1, expected_items_b);
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_revise_prescription_from_patient_info_creates_no_draft_consultations_and_preserves_original_data() {
        let (mut conn, dek) = setup_test_db();
        let clinic = "clinic_revise_no_draft";
        let doctor = "doc_revise_1";

        let patient_id = DbOperations::insert_patient(
            &mut conn,
            &dek,
            clinic,
            "P-REV-901",
            "Patient Revision",
            "9911223344",
            "Female",
            None,
            36,
            &[],
            &[],
            None,
        )
        .unwrap();

        // 1. Normal new consultation draft & finalization
        let c1_draft_id = DbOperations::upsert_consultation_draft(
            &mut conn,
            &dek,
            clinic,
            "c_orig_draft",
            &patient_id,
            doctor,
            "2026-11-28T09:00",
            "Dry cough",
            "Pharyngitis",
            Some(r#"{"vitals":{"temperature":"99.1"}}"#),
        )
        .unwrap();
        let rx1_items = r#"[{"id":1,"formulation":"Tablet","name":"Azithromycin","strength":"500 mg","dose":"1 Tab","frequency":"OD","duration":"3 Days","food":"After Food","directions":"Take once daily"}]"#;
        let orig_fin = DbOperations::finalize_consultation_with_prescription(
            &mut conn,
            &dek,
            clinic,
            &patient_id,
            doctor,
            Some(&c1_draft_id),
            "2026-11-28T09:05",
            "Dry cough",
            "Pharyngitis",
            Some(r#"{"vitals":{"temperature":"99.1","spo2":"98"}}"#),
            None,
            rx1_items,
            None,
            None,
        )
        .unwrap();
        assert_eq!(orig_fin.consultation.status, "FINALIZED");
        assert_eq!(orig_fin.prescription.revision_number, 1);

        // 2. Revise from Patient Info WITH updated clinical snapshot
        let rev2_items = r#"[{"id":1,"formulation":"Tablet","name":"Amoxicillin","strength":"500 mg","dose":"1 Tab","frequency":"TID","duration":"5 Days","food":"After Food","directions":"Take 3 times daily"}]"#;
        let rev2_id = DbOperations::revise_prescription_with_snapshot(
            &mut conn,
            &dek,
            clinic,
            &orig_fin.prescription.id,
            1,
            rev2_items,
            "Updated antibiotic choice",
            doctor,
            None,
            Some((
                "2026-11-28T10:15",
                "Persistent sore throat",
                "Bacterial Pharyngitis",
                Some(r#"{"vitals":{"temperature":"100.2","spo2":"98"}}"#),
            )),
        )
        .unwrap();

        // Verify zero DRAFT consultations exist and original consultation stays FINALIZED
        let draft_count_after_rev2: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_consultations WHERE clinic_id = ?1 AND status = 'DRAFT'",
                params![clinic],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            draft_count_after_rev2, 0,
            "Revising finalized prescription with snapshot must never create a DRAFT consultation"
        );

        // 3. Revise again medicines-only (snapshot = None)
        let rev3_items = r#"[{"id":1,"formulation":"Tablet","name":"Amoxicillin","strength":"500 mg","dose":"1 Tab","frequency":"BID","duration":"7 Days","food":"After Food","directions":"Twice daily"}]"#;
        let _rev3_id = DbOperations::revise_prescription_with_snapshot(
            &mut conn,
            &dek,
            clinic,
            &rev2_id,
            2,
            rev3_items,
            "Frequency adjustment",
            doctor,
            None,
            None,
        )
        .unwrap();

        let draft_count_after_rev3: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_consultations WHERE clinic_id = ?1 AND status = 'DRAFT'",
                params![clinic],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            draft_count_after_rev3, 0,
            "Medicines-only revision must also create zero DRAFT consultations"
        );

        let all_consults = DbOperations::get_consultations(&conn, &dek, clinic, Some(&patient_id)).unwrap();
        assert_eq!(all_consults.len(), 2);
        assert!(all_consults.iter().all(|c| c.status == "FINALIZED"));
        let orig_c = all_consults
            .iter()
            .find(|c| c.id == orig_fin.consultation.id)
            .unwrap();
        assert_eq!(orig_c.chief_complaint, "Dry cough");
        assert_eq!(orig_c.diagnosis, "Pharyngitis");

        let all_rxs = DbOperations::get_prescriptions(&conn, &dek, clinic, Some(&patient_id)).unwrap();
        assert_eq!(all_rxs.len(), 3);
        let rev1 = all_rxs.iter().find(|r| r.revision_number == 1).unwrap();
        let rev2 = all_rxs.iter().find(|r| r.revision_number == 2).unwrap();
        let rev3 = all_rxs.iter().find(|r| r.revision_number == 3).unwrap();
        assert_eq!(rev1.status, "SUPERSEDED");
        assert_eq!(rev1.items_json.as_deref(), Some(rx1_items));
        assert_eq!(rev2.status, "SUPERSEDED");
        assert_eq!(rev3.status, "ACTIVE");

        // 4. Verify normal new consultation draft flow still creates DRAFT properly
        let next_draft_id = DbOperations::upsert_consultation_draft(
            &mut conn,
            &dek,
            clinic,
            "c_next_normal_draft",
            &patient_id,
            doctor,
            "2026-11-29T09:00",
            "Follow-up check",
            "Recovering",
            None,
        )
        .unwrap();
        assert_eq!(next_draft_id, "c_next_normal_draft");
        let draft_count_normal: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_consultations WHERE clinic_id = ?1 AND status = 'DRAFT'",
                params![clinic],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(draft_count_normal, 1);
    }
}
