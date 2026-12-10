use rusqlite::{params, Connection};
use std::collections::HashMap;
use thiserror::Error;
use crate::crypto::key_manager::DatabaseEncryptionKey;
use crate::crypto::{compute_phone_hmac, decrypt_payload, encrypt_payload, CryptoError};
use super::schema::{
    has_genuine_allergy_entries, parse_sequential_patient_id_code, ClinicalData,
    PatientDemographics, CREATE_MIGRATIONS_TABLE, MIGRATION_V1_SQL, MIGRATION_V2_SQL,
    MIGRATION_V3_SQL, MIGRATION_V4_SQL, MIGRATION_V5_SQL, MIGRATION_V6_SQL, MIGRATION_V7_SQL,
    MIGRATION_V8_SQL, MIGRATION_V9_SQL, MIGRATION_V10_SQL, MIGRATION_V11_SQL, MIGRATION_V12_SQL,
    MIGRATION_V13_SQL, MIGRATION_V14_SQL, MIGRATION_V15_TRIGGERS_SQL, MIGRATION_V16_SQL,
    MIGRATION_V17_INDEXES_AND_TRIGGERS_SQL, MIGRATION_V18_SQL, MIGRATION_V18_TRIGGERS_SQL,
    MIGRATION_V19_SQL, MIGRATION_V20_SQL, MIGRATION_V21_SQL, MIGRATION_V22_SQL,
    MIGRATION_V23_SQL,
};

#[derive(Error, Debug)]
pub enum MigrationError {
    #[error("SQLite database error during migration: {0}")]
    SqliteError(#[from] rusqlite::Error),

    #[error("Cryptography error during schema data migration: {0}")]
    CryptoError(#[from] CryptoError),

    #[error("Serialization error during schema migration: {0}")]
    SerializationError(#[from] serde_json::Error),

    #[error("Migration transaction failed: {0}")]
    TransactionError(String),

    #[error("Unsupported schema version: database is at version {0}, but this client only supports up to version 24. Please update the application.")]
    UnsupportedSchemaVersion(i32),
}

pub struct MigrationRunner;

impl MigrationRunner {
    pub fn run_migrations(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
    ) -> Result<(), MigrationError> {
        // 1. Ensure migrations table exists
        conn.execute(CREATE_MIGRATIONS_TABLE, [])?;

        // Disable foreign keys during table reconstruction migrations (SQLite requirement).
        // Must be performed outside any active transaction block.
        conn.pragma_update(None, "foreign_keys", "OFF")?;

        let migration_res = Self::run_migration_steps(conn, dek);

        // Foreign keys pragma MUST be restored on every success and failure path outside transactions
        let restore_res = conn.pragma_update(None, "foreign_keys", "ON");

        match migration_res {
            Ok(()) => {
                restore_res?;
                Ok(())
            }
            Err(e) => {
                if let Err(r_err) = restore_res {
                    log::error!(
                        "Failed to restore foreign_keys pragma on migration failure path: {r_err}"
                    );
                }
                Err(e)
            }
        }
    }

    fn run_migration_steps(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
    ) -> Result<(), MigrationError> {
        // 2. Safeguard: Reject unsupported future schema versions
        let max_version: i32 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);

        if max_version > 24 {
            return Err(MigrationError::UnsupportedSchemaVersion(max_version));
        }

        // 3. Check if v1 has already been applied
        let v1_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 1)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v1_applied {
            log::info!("Applying local offline SQLite migration v1 (Foundation baseline)...");
            let tx = conn.transaction()?;
            tx.execute_batch(MIGRATION_V1_SQL)?;
            tx.execute(
                "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
                params![1, "initial_foundation_schema", "v1_cliniqo_offline_schema"],
            )?;
            tx.commit()?;
            log::info!("Migration v1 applied successfully.");
        }

        // 4. Check if v2 (Zero Plaintext Encryption at Rest) has already been applied
        let v2_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 2)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v2_applied {
            log::info!("Applying local offline SQLite migration v2 (Zero-plaintext encryption at rest)...");
            Self::migrate_to_v2(conn, dek)?;
            log::info!("Migration v2 applied successfully. All sensitive clinical data and outbox mutations encrypted.");
        }

        // 5. Check if v3 (Sync Engine State & Conflict Extensions) has already been applied
        let v3_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 3)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v3_applied {
            log::info!("Applying local offline SQLite migration v3 (Sync state & conflict resolution)...");
            Self::migrate_to_v3(conn)?;
            log::info!("Migration v3 applied successfully. Sync state and extended conflict schemas active.");
        }

        // 6. Check if v4 (Billing & Clinical Formulary) has already been applied
        let v4_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 4)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v4_applied {
            log::info!("Applying local offline SQLite migration v4 (Billing & Clinical Formulary)...");
            Self::migrate_to_v4(conn)?;
            log::info!("Migration v4 applied successfully. Billing and clinical formulary schemas active.");
        }

        // 7. Check if v5 has already been applied
        let v5_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 5)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v5_applied {
            log::info!("Applying local offline SQLite migration v5 (Catalogue offline cache)...");
            Self::migrate_to_v5(conn)?;
            log::info!("Migration v5 applied successfully. Local catalogue cache active.");
        }

        // 8. Check if v6 (Clinic profile persistence) has already been applied
        let v6_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 6)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v6_applied {
            log::info!("Applying local offline SQLite migration v6 (Clinic profile persistence)...");
            Self::migrate_to_v6(conn)?;
            log::info!("Migration v6 applied successfully. Local clinic profile active.");
        }

        // 9. Check if v7 (CDCI ProductMaster 104,367 backfill & reconciliation) has already been applied
        let v7_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 7)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v7_applied {
            log::info!("Applying local offline SQLite migration v7 (CDCI ProductMaster 104,367 backfill & reconciliation)...");
            Self::migrate_to_v7(conn)?;
            log::info!("Migration v7 applied successfully. Catalogue reconciliation complete.");
        }

        // 10. Check if v8 (Doctor profile persistence) has already been applied
        let v8_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 8)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v8_applied {
            log::info!("Applying local offline SQLite migration v8 (Doctor profile credentials persistence)...");
            Self::migrate_to_v8(conn)?;
            log::info!("Migration v8 applied successfully. Local doctor profile active.");
        }

        // 11. Check if v9 (Inventory stock tracking) has been applied
        let v9_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 9)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v9_applied {
            log::info!("Applying local offline SQLite migration v9 (Inventory stock tracking)...");
            Self::migrate_to_v9(conn)?;
            log::info!("Migration v9 applied successfully. Local inventory stock active.");
        }

        // 12. Check if v10 (Clinical Library & Import Batches) has been applied
        let v10_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 10)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v10_applied {
            log::info!("Applying local offline SQLite migration v10 (Clinical library & import tracking)...");
            Self::migrate_to_v10(conn)?;
            log::info!("Migration v10 applied successfully. Local clinical library active.");
        }

        // 13. Check if v11 (Purge legacy CDCI dataset) has been applied
        let v11_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 11)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v11_applied {
            log::info!("Applying local offline SQLite migration v11 (Purge CDCI dataset)...");
            Self::migrate_to_v11(conn)?;
            log::info!("Migration v11 applied successfully. Legacy CDCI tables purged.");
        }

        // 14. Check if v12 (Sequential Patient Counters) has been applied
        let v12_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 12)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v12_applied {
            log::info!("Applying local offline SQLite migration v12 (Sequential patient counters)...");
            let tx = conn.transaction()?;
            tx.execute_batch(MIGRATION_V12_SQL)?;
            tx.execute(
                "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
                params![12, "sequential_patient_counters", "v12_seq_counters"],
            )?;
            tx.commit()?;
            log::info!("Migration v12 applied successfully. Sequential patient counters active.");
        }

        // 15. Check if v13 (Patient mutation idempotency) has been applied
        let v13_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 13)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v13_applied {
            log::info!("Applying local offline SQLite migration v13 (Patient mutation idempotency)...");
            let tx = conn.transaction()?;
            tx.execute_batch(MIGRATION_V13_SQL)?;
            tx.execute(
                "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
                params![13, "patient_mutation_idempotency", "v13_mutation_idempotency"],
            )?;
            tx.commit()?;
            log::info!("Migration v13 applied successfully. Patient mutation idempotency active.");
        }

        // 16. Check if v14 (Performance indexes, phone_hmac blind-index, last_visit_at, FTS5, sequence seed) has been applied
        let v14_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 14)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v14_applied {
            log::info!("Applying local offline SQLite migration v14 (Composite indexes, phone_hmac blind index, FTS5)...");
            Self::migrate_to_v14(conn, dek)?;
            log::info!("Migration v14 applied successfully. High-scale query optimizations active.");
        }

        // 17. Check if v15 (Clinic-scoped prescription identity uniqueness & sequential counters) has been applied
        let v15_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 15)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v15_applied {
            log::info!("Applying local offline SQLite migration v15 (Prescription identity integrity & uniqueness)...");
            Self::migrate_to_v15(conn)?;
            log::info!("Migration v15 applied successfully. Clinic-scoped prescription uniqueness active.");
        }

        // 18. Check if v16 (OPD + IPD Inpatient Admissions, UDI ID & Discharge Card architecture) has been applied
        let v16_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 16)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v16_applied {
            log::info!("Applying local offline SQLite migration v16 (IPD admissions & discharge base tables)...");
            Self::migrate_to_v16(conn)?;
            log::info!("Migration v16 applied successfully.");
        }

        // 19. Check if v17 (UHID HMS-MUM-YYYY-NNNNNN naming, Under Treatment default, strict immutability guards) has been applied
        let v17_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 17)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v17_applied {
            log::info!("Applying local offline SQLite migration v17 (UHID schema & IPD data integrity)...");
            Self::migrate_to_v17(conn)?;
            log::info!("Migration v17 applied successfully. UHID and atomic IPD integrity active.");
        }

        // 20. Check if v18 (Prescription patient-isolation ownership triggers & non-destructive integrity audit) has been applied
        let v18_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 18)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v18_applied {
            log::info!("Applying local offline SQLite migration v18 (Prescription patient isolation & integrity audit)...");
            Self::migrate_to_v18(conn)?;
            log::info!("Migration v18 applied successfully. Strict prescription ownership invariants active.");
        }

        // 21. Check if v19 (Doctor profile optional co-doctor credentials) has been applied
        let v19_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 19)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v19_applied {
            log::info!("Applying local offline SQLite migration v19 (Doctor profile co-doctor fields)...");
            Self::migrate_to_v19(conn)?;
            log::info!("Migration v19 applied successfully. Doctor profile co-doctor fields active.");
        }

        // 22. Check if v20 (Doctor profile multiple co-doctors JSON) has been applied
        let v20_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 20)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v20_applied {
            log::info!("Applying local offline SQLite migration v20 (Doctor profile multiple co-doctors json)...");
            Self::migrate_to_v20(conn)?;
            log::info!("Migration v20 applied successfully. Doctor profile multiple co-doctors active.");
        }

        let v21_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 21)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v21_applied {
            log::info!("Applying local offline SQLite migration v21 (Reusable advice library)...");
            Self::migrate_to_v21(conn)?;
            log::info!("Migration v21 applied successfully. Reusable advice library active.");
        }

        let v22_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 22)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v22_applied {
            log::info!("Applying local offline SQLite migration v22 (Restrict deletion of patients with clinical history)...");
            Self::migrate_to_v22(conn)?;
            log::info!("Migration v22 applied successfully. Linked patient history is protected.");
        }

        let v23_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 23)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v23_applied {
            log::info!("Applying local offline SQLite migration v23 (Patient archival tombstone columns)...");
            Self::migrate_to_v23(conn)?;
            log::info!("Migration v23 applied successfully. Patient soft-delete tombstones active.");
        }

        let v24_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 24)",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if !v24_applied {
            log::info!("Applying local offline SQLite migration v24 (Reusable advice remains local-only)...");
            Self::migrate_to_v24(conn)?;
            log::info!("Migration v24 applied successfully. Reusable advice sync metadata was localized without changing saved content.");
        }

        Ok(())
    }

    fn migrate_to_v21(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V21_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![21, "clinic_scoped_reusable_advice", "v21_advice_instructions"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v22(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V22_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![22, "restrict_patient_delete_with_history", "v22_patient_history_restrict"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v23(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        let mut has_is_deleted = false;
        let mut has_deleted_at = false;
        {
            let mut stmt = tx.prepare("PRAGMA table_info(local_patients)")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let col_name: String = row.get(1)?;
                if col_name == "is_deleted" {
                    has_is_deleted = true;
                } else if col_name == "deleted_at" {
                    has_deleted_at = true;
                }
            }
        }
        if !has_is_deleted {
            tx.execute(
                "ALTER TABLE local_patients ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1))",
                [],
            )?;
        }
        if !has_deleted_at {
            tx.execute(
                "ALTER TABLE local_patients ADD COLUMN deleted_at TEXT NULL",
                [],
            )?;
        }
        tx.execute_batch(MIGRATION_V23_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![23, "patient_soft_delete_tombstones", "v23_patient_soft_delete"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v24(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE local_advice_instructions SET sync_status = 'LOCAL_ONLY' WHERE sync_status != 'LOCAL_ONLY'",
            [],
        )?;
        tx.execute(
            "UPDATE local_sync_outbox SET sync_status = 'CANCELLED', last_error = 'Reusable advice is local-only' WHERE entity_type = 'ADVICE_INSTRUCTION' AND sync_status NOT IN ('CANCELLED', 'SYNCED')",
            [],
        )?;
        tx.execute(
            "UPDATE local_sync_conflicts SET status = 'RESOLVED', resolution_strategy = 'USE_LOCAL', resolved_at = CURRENT_TIMESTAMP WHERE entity_type = 'ADVICE_INSTRUCTION' AND status = 'OPEN'",
            [],
        )?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![24, "reusable_advice_local_only", "v24_local_only_advice"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v2(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
    ) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;

        // Execute DDL creating V2 target tables
        tx.execute_batch(MIGRATION_V2_SQL)?;

        // Check if old local_patients has unencrypted 'name' column
        let has_old_patient_name: bool = {
            let mut stmt = tx.prepare("PRAGMA table_info(local_patients)")?;
            let mut rows = stmt.query([])?;
            let mut found = false;
            while let Some(row) = rows.next()? {
                let col_name: String = row.get(1)?;
                if col_name == "name" {
                    found = true;
                    break;
                }
            }
            found
        };

        if has_old_patient_name {
            log::info!("Migrating existing v1 patient records to encrypted format...");
            let mut select_stmt = tx.prepare(
                r#"
                SELECT id, server_id, clinic_id, patient_code, name, phone, gender,
                       date_of_birth, age, allergies_json, conditions_json, sync_status,
                       server_version, local_version, created_at, updated_at
                FROM local_patients
                "#,
            )?;

            let old_patients: Vec<(
                String,
                Option<String>,
                String,
                String,
                String,
                String,
                String,
                Option<String>,
                i32,
                String,
                String,
                String,
                i32,
                i32,
                String,
                String,
            )> = select_stmt
                .query_map([], |row| {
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
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            drop(select_stmt);

            for p in old_patients {
                let allergies: Vec<String> = serde_json::from_str(&p.9).unwrap_or_default();
                let conditions: Vec<String> = serde_json::from_str(&p.10).unwrap_or_default();
                let demo = PatientDemographics {
                    name: p.4,
                    phone: p.5,
                    gender: p.6,
                    date_of_birth: p.7,
                    age: p.8,
                    allergies,
                    conditions,
                    sensitive_notes: None,
                };

                let demo_json = serde_json::to_vec(&demo)?;
                let (enc_bytes, nonce) = encrypt_payload(&dek.key, &demo_json)?;

                tx.execute(
                    r#"
                    INSERT INTO local_patients_v2 (
                        id, server_id, clinic_id, patient_code, encrypted_demographics, nonce,
                        sync_status, server_version, local_version, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                    "#,
                    params![p.0, p.1, p.2, p.3, enc_bytes, nonce, p.11, p.12, p.13, p.14, p.15],
                )?;
            }
        }

        // Migrate consultations if old table has plaintext 'diagnosis'
        let has_old_diagnosis: bool = {
            let mut stmt = tx.prepare("PRAGMA table_info(local_consultations)")?;
            let mut rows = stmt.query([])?;
            let mut found = false;
            while let Some(row) = rows.next()? {
                let col_name: String = row.get(1)?;
                if col_name == "diagnosis" {
                    found = true;
                    break;
                }
            }
            found
        };

        if has_old_diagnosis {
            log::info!("Migrating existing v1 consultation records to encrypted format...");
            let mut select_stmt = tx.prepare(
                r#"
                SELECT id, server_id, clinic_id, patient_id, doctor_id, consultation_date,
                       status, chief_complaint, diagnosis, sync_status,
                       server_version, local_version, created_at, updated_at
                FROM local_consultations
                "#,
            )?;

            let old_consults: Vec<(
                String,
                Option<String>,
                String,
                String,
                String,
                String,
                String,
                String,
                String,
                String,
                i32,
                i32,
                String,
                String,
            )> = select_stmt
                .query_map([], |row| {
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
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            drop(select_stmt);

            for c in old_consults {
                let clinical_data = ClinicalData {
                    chief_complaint: c.7,
                    diagnosis: c.8,
                    clinical_snapshot_json: None,
                };
                let clinical_bytes = serde_json::to_vec(&clinical_data)?;
                let (enc_bytes, nonce) = encrypt_payload(&dek.key, &clinical_bytes)?;

                tx.execute(
                    r#"
                    INSERT INTO local_consultations_v2 (
                        id, server_id, clinic_id, patient_id, doctor_id, consultation_date, status,
                        encrypted_clinical_data, nonce, sync_status, server_version, local_version,
                        created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                    "#,
                    params![c.0, c.1, c.2, c.3, c.4, c.5, c.6, enc_bytes, nonce, c.9, c.10, c.11, c.12, c.13],
                )?;
            }
        }

        // Migrate outbox if old table has plaintext 'payload_json'
        let has_old_outbox_payload: bool = {
            let mut stmt = tx.prepare("PRAGMA table_info(local_sync_outbox)")?;
            let mut rows = stmt.query([])?;
            let mut found = false;
            while let Some(row) = rows.next()? {
                let col_name: String = row.get(1)?;
                if col_name == "payload_json" {
                    found = true;
                    break;
                }
            }
            found
        };

        if has_old_outbox_payload {
            log::info!("Migrating existing v1 outbox records to encrypted payload format...");
            let mut select_stmt = tx.prepare(
                r#"
                SELECT id, clinic_id, entity_type, entity_id, action, idempotency_key,
                       payload_json, sync_status, retry_count, last_error, created_at, synced_at
                FROM local_sync_outbox
                "#,
            )?;

            let old_outbox: Vec<(
                String,
                String,
                String,
                String,
                String,
                String,
                String,
                String,
                i32,
                Option<String>,
                String,
                Option<String>,
            )> = select_stmt
                .query_map([], |row| {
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
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()?;

            drop(select_stmt);

            for o in old_outbox {
                let (enc_bytes, nonce) = encrypt_payload(&dek.key, o.6.as_bytes())?;
                tx.execute(
                    r#"
                    INSERT INTO local_sync_outbox_v2 (
                        id, clinic_id, entity_type, entity_id, action, idempotency_key,
                        encrypted_payload, nonce, sync_status, retry_count, last_error, created_at, synced_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                    "#,
                    params![o.0, o.1, o.2, o.3, o.4, o.5, enc_bytes, nonce, o.7, o.8, o.9, o.10, o.11],
                )?;
            }
        }

        // Copy existing prescriptions if table exists
        let has_old_prescriptions: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_prescriptions')",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if has_old_prescriptions {
            log::info!("Preserving existing v1 prescriptions into encrypted v2 table...");
            tx.execute(
                r#"
                INSERT INTO local_prescriptions_v2 (
                    id, server_id, clinic_id, consultation_id, patient_id, doctor_id,
                    prescription_number, revision_number, status, encrypted_items, nonce,
                    sync_status, server_version, local_version, created_at, updated_at
                )
                SELECT id, server_id, clinic_id, consultation_id, patient_id, doctor_id,
                       prescription_number, revision_number, status, encrypted_items, nonce,
                       sync_status, server_version, local_version, created_at, updated_at
                FROM local_prescriptions
                "#,
                [],
            )?;
        }

        // Atomically replace old tables with encrypted V2 tables
        tx.execute_batch(
            r#"
            DROP TABLE IF EXISTS local_patients;
            ALTER TABLE local_patients_v2 RENAME TO local_patients;

            DROP TABLE IF EXISTS local_consultations;
            ALTER TABLE local_consultations_v2 RENAME TO local_consultations;

            DROP TABLE IF EXISTS local_prescriptions;
            ALTER TABLE local_prescriptions_v2 RENAME TO local_prescriptions;

            DROP TABLE IF EXISTS local_sync_outbox;
            ALTER TABLE local_sync_outbox_v2 RENAME TO local_sync_outbox;
            "#,
        )?;

        // Record migration in schema_migrations
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![2, "encrypted_fields_at_rest", "v2_cliniqo_zero_plaintext"],
        )?;

        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v3(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;

        // 1. Create local_sync_state table and index
        tx.execute_batch(MIGRATION_V3_SQL)?;

        // 2. Check and alter local_sync_conflicts idempotently
        let (has_resolution_payload, has_status) = {
            let mut stmt = tx.prepare("PRAGMA table_info(local_sync_conflicts)")?;
            let mut rows = stmt.query([])?;
            let mut has_res = false;
            let mut has_st = false;
            while let Some(row) = rows.next()? {
                let col_name: String = row.get(1)?;
                if col_name == "resolution_payload" {
                    has_res = true;
                } else if col_name == "status" {
                    has_st = true;
                }
            }
            (has_res, has_st)
        };

        if !has_resolution_payload {
            tx.execute(
                "ALTER TABLE local_sync_conflicts ADD COLUMN resolution_payload TEXT NULL",
                [],
            )?;
        }

        if !has_status {
            tx.execute(
                "ALTER TABLE local_sync_conflicts ADD COLUMN status TEXT NOT NULL DEFAULT 'OPEN'",
                [],
            )?;
        }

        // 3. Create conflict querying indexes
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status ON local_sync_conflicts(status)",
            [],
        )?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_sync_conflicts_entity ON local_sync_conflicts(entity_type, entity_id)",
            [],
        )?;

        // 4. Record migration in schema_migrations
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![3, "sync_engine_state_and_conflicts_v3", "v3_cliniqo_sync_state"],
        )?;

        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v4(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V4_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![4, "billing_and_formulary_v4", "v4_cliniqo_billing_formulary_schema"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v5(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V5_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![5, "catalogue_offline_cache_v5", "v5_cliniqo_catalogue_cache_schema"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v6(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V6_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![6, "clinic_profile_persistence_v6", "v6_cliniqo_clinic_profile_schema"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v7(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V7_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![7, "catalogue_product_master_backfill", "v7_cdci_104367_reconciled"],
        )?;
        tx.commit()?;

        // Perform backfill/reconciliation of the local catalogue cache in app runtime
        #[cfg(not(test))]
        if let Err(e) = crate::db::catalogue_seed::reconcile_and_seed_local_catalogue(conn, None) {
            log::warn!("Migration v7 catalogue reconciliation note: {e}");
        }

        Ok(())
    }

    fn migrate_to_v8(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V8_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![8, "doctor_profile_persistence_v8", "v8_cliniqo_doctor_profile_schema"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v9(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V9_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![9, "inventory_stock_tracking_v9", "v9_cliniqo_inventory_stock_schema"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v10(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V10_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![10, "clinical_library_and_import_batches_v10", "v10_cliniqo_clinical_library_schema"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v11(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V11_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![11, "purge_cdci_dataset_v11", "v11_cliniqo_purge_cdci_dataset_schema"],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v14(
        conn: &mut Connection,
        dek: &DatabaseEncryptionKey,
    ) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;

        // 1. Add V14 columns to local_patients idempotently
        let (has_phone_hmac, has_last_visit_at, has_has_allergy, has_condition_count) = {
            let mut stmt = tx.prepare("PRAGMA table_info(local_patients)")?;
            let mut rows = stmt.query([])?;
            let mut p = false;
            let mut l = false;
            let mut a = false;
            let mut c = false;
            while let Some(row) = rows.next()? {
                let col: String = row.get(1)?;
                match col.as_str() {
                    "phone_hmac" => p = true,
                    "last_visit_at" => l = true,
                    "has_allergy" => a = true,
                    "condition_count" => c = true,
                    _ => {}
                }
            }
            (p, l, a, c)
        };

        if !has_phone_hmac {
            tx.execute("ALTER TABLE local_patients ADD COLUMN phone_hmac BLOB NULL", [])?;
        }
        if !has_last_visit_at {
            tx.execute("ALTER TABLE local_patients ADD COLUMN last_visit_at TEXT NULL", [])?;
        }
        if !has_has_allergy {
            tx.execute(
                "ALTER TABLE local_patients ADD COLUMN has_allergy INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        if !has_condition_count {
            tx.execute(
                "ALTER TABLE local_patients ADD COLUMN condition_count INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }

        // 2. Create composite indexes, last_visit_at sync triggers, and FTS5 tables/triggers
        tx.execute_batch(MIGRATION_V14_SQL)?;

        // 3. Backfill phone_hmac, has_allergy, condition_count, and max sequence per clinic
        let existing_patients: Vec<(String, String, String, Vec<u8>, Vec<u8>)> = {
            let mut stmt = tx.prepare(
                "SELECT id, clinic_id, patient_code, encrypted_demographics, nonce FROM local_patients",
            )?;
            let mapped = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Vec<u8>>(3)?,
                        row.get::<_, Vec<u8>>(4)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            mapped
        };

        let mut max_seq_by_clinic: HashMap<String, u32> = HashMap::new();
        {
            let mut update_stmt = tx.prepare(
                "UPDATE local_patients SET phone_hmac = ?1, has_allergy = ?2, condition_count = ?3 WHERE id = ?4",
            )?;
            for (pid, cid, pcode, enc_demo, nonce) in existing_patients {
                if let Some(parsed_seq) = parse_sequential_patient_id_code(&pcode) {
                    let entry = max_seq_by_clinic.entry(cid.clone()).or_insert(0);
                    if parsed_seq > *entry {
                        *entry = parsed_seq;
                    }
                } else {
                    max_seq_by_clinic.entry(cid).or_insert(0);
                }

                let dec = decrypt_payload(&dek.key, &enc_demo, &nonce)?;
                let demo: PatientDemographics = serde_json::from_slice(&dec)?;
                let phone_hmac = compute_phone_hmac(&dek.key, &demo.phone)?;
                let has_allergy: i64 = if has_genuine_allergy_entries(&demo.allergies) { 1 } else { 0 };
                let condition_count: i64 = demo.conditions.len() as i64;
                update_stmt.execute(params![phone_hmac, has_allergy, condition_count, pid])?;
            }
        }

        // 4. Backfill last_visit_at cleanly from existing finalized/active consultations
        tx.execute(
            r#"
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
            "#,
            [],
        )?;

        // 5. Seed local_seq_counters so get_next_patient_code / allocate_next_patient_code_tx are O(1)
        {
            let mut seq_stmt = tx.prepare(
                r#"
                INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
                VALUES (?1, 'patient', ?2)
                ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
                    last_seq = MAX(local_seq_counters.last_seq, excluded.last_seq)
                "#,
            )?;
            for (cid, max_seq) in max_seq_by_clinic {
                seq_stmt.execute(params![cid, max_seq])?;
            }
        }

        // 6. Populate FTS5 search indexes from existing clinical library and inventory stock
        tx.execute_batch(
            r#"
            DELETE FROM local_clinical_library_fts;
            INSERT INTO local_clinical_library_fts (item_id, clinic_id, name, generic_name, brand_name, composition)
            SELECT id, clinic_id, name, COALESCE(generic_name, ''), COALESCE(brand_name, ''), COALESCE(composition, '')
            FROM local_clinical_library_v1
            WHERE is_active = 1;

            DELETE FROM local_inventory_stock_fts;
            INSERT INTO local_inventory_stock_fts (item_id, clinic_id, product_name, company)
            SELECT id, clinic_id, product_name, COALESCE(company, '')
            FROM local_inventory_stock_v1;
            "#,
        )?;

        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![14, "performance_indexes_phone_hmac_fts5_v14", "v14_cliniqo_performance_blind_index"],
        )?;

        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v15(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;

        // Only create strict unique indexes when no pre-existing legacy collisions exist,
        // avoiding any destructive mutation or deletion of historical user records.
        let dup_num_rev_count: i64 = tx.query_row(
            r#"
            SELECT COUNT(*) FROM (
                SELECT 1
                FROM local_prescriptions
                GROUP BY clinic_id, prescription_number, revision_number
                HAVING COUNT(*) > 1
            )
            "#,
            [],
            |r| r.get(0),
        )?;
        if dup_num_rev_count == 0 {
            tx.execute_batch(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_prescriptions_v15_unique_num_rev ON local_prescriptions(clinic_id, prescription_number, revision_number);",
            )?;
        }

        // Always install BEFORE INSERT trigger so every future write enforces clinic-scoped uniqueness.
        tx.execute_batch(MIGRATION_V15_TRIGGERS_SQL)?;

        // Seed sequential prescription counters per clinic & year from any existing RX-YYYY-NNNN rows.
        let mut max_rx_seq: std::collections::HashMap<(String, String), u32> = std::collections::HashMap::new();
        {
            let mut stmt = tx.prepare(
                "SELECT clinic_id, prescription_number FROM local_prescriptions WHERE prescription_number LIKE 'RX-%-%'",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (cid, rx_num) = row?;
                let parts: Vec<&str> = rx_num.split('-').collect();
                if parts.len() == 3 && parts[0] == "RX" && parts[1].len() == 4 && parts[1].chars().all(|c| c.is_ascii_digit()) {
                    if let Ok(seq) = parts[2].parse::<u32>() {
                        let key = (cid, format!("prescription_{}", parts[1]));
                        let entry = max_rx_seq.entry(key).or_insert(0);
                        if seq > *entry {
                            *entry = seq;
                        }
                    }
                }
            }
        }
        {
            let mut seq_stmt = tx.prepare(
                r#"
                INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq)
                VALUES (?1, ?2, ?3)
                ON CONFLICT(clinic_id, sequence_name) DO UPDATE SET
                    last_seq = MAX(local_seq_counters.last_seq, excluded.last_seq)
                "#,
            )?;
            for ((cid, seq_name), max_seq) in max_rx_seq {
                seq_stmt.execute(params![cid, seq_name, max_seq])?;
            }
        }

        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![15, "prescription_identity_uniqueness_v15", "v15_cliniqo_rx_integrity"],
        )?;

        tx.commit()?;
        Ok(())
    }

    fn migrate_to_v16(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;

        // 1. Add udi_id nullable column to local_patients only if neither udi_id nor uhid exists yet
        let has_udi_or_uhid: bool = Self::table_has_column(&tx, "local_patients", "udi_id")?
            || Self::table_has_column(&tx, "local_patients", "uhid")?;

        if !has_udi_or_uhid {
            tx.execute("ALTER TABLE local_patients ADD COLUMN udi_id TEXT NULL;", [])?;
        }

        // 2. Create IPD tables, indexes, and trigger only if local_ipd_admissions does not exist yet
        let adm_table_exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_ipd_admissions')",
            [],
            |r| r.get(0),
        )?;
        if !adm_table_exists {
            tx.execute_batch(MIGRATION_V16_SQL)?;
        }

        // 3. Enforce clinic-scoped unique non-NULL UDI IDs when no pre-existing collision exists
        if Self::table_has_column(&tx, "local_patients", "udi_id")? {
            let dup_udi_count: i64 = tx.query_row(
                r#"
                SELECT COUNT(*) FROM (
                    SELECT 1
                    FROM local_patients
                    WHERE udi_id IS NOT NULL AND TRIM(udi_id) != ''
                    GROUP BY clinic_id, udi_id
                    HAVING COUNT(*) > 1
                )
                "#,
                [],
                |r| r.get(0),
            )?;
            if dup_udi_count == 0 {
                tx.execute_batch(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_v16_udi ON local_patients(clinic_id, udi_id) WHERE udi_id IS NOT NULL;",
                )?;
            }
        }

        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![16, "ipd_admissions_and_discharge_v16", "v16_cliniqo_opd_ipd"],
        )?;

        tx.commit()?;
        Ok(())
    }

    fn table_has_column(
        tx: &rusqlite::Transaction,
        table: &str,
        column: &str,
    ) -> Result<bool, MigrationError> {
        let pragma = format!("PRAGMA table_info({table})");
        let mut stmt = tx.prepare(&pragma)?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            if name == column {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn migrate_to_v17(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;

        // Drop old triggers/indexes referencing udi_id before column rename
        tx.execute_batch(
            r#"
            DROP TRIGGER IF EXISTS trg_patients_v16_udi_immutable;
            DROP INDEX IF EXISTS idx_patients_v16_udi;
            DROP INDEX IF EXISTS idx_ipd_adm_v16_udi;
            DROP INDEX IF EXISTS idx_ipd_adm_v16_one_active_per_patient;
            "#,
        )?;

        for table in ["local_patients", "local_ipd_admissions", "local_ipd_discharges"] {
            let has_uhid = Self::table_has_column(&tx, table, "uhid")?;
            let has_udi = Self::table_has_column(&tx, table, "udi_id")?;
            if !has_uhid && has_udi {
                let sql = format!("ALTER TABLE {table} RENAME COLUMN udi_id TO uhid;");
                tx.execute(&sql, [])?;
            } else if !has_uhid && table == "local_patients" {
                tx.execute("ALTER TABLE local_patients ADD COLUMN uhid TEXT NULL;", [])?;
            }
        }

        tx.execute_batch(MIGRATION_V17_INDEXES_AND_TRIGGERS_SQL)?;

        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![17, "ipd_uhid_and_atomic_integrity_v17", "v17_cliniqo_uhid_ipd"],
        )?;

        tx.commit()?;
        Ok(())
    }

    /// Scans `local_prescriptions` non-destructively for any legacy cross-patient consultation links
    /// or orphan consultation/patient references, recording them in `local_data_integrity_audit`
    /// without altering or deleting any clinical rows, and activates V18 ownership triggers.
    pub fn migrate_to_v18(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        tx.execute_batch(MIGRATION_V18_SQL)?;
        Self::scan_and_record_prescription_anomalies_tx(&tx, None)?;
        tx.execute_batch(MIGRATION_V18_TRIGGERS_SQL)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![18, "prescription_patient_isolation_v18", "v18_cliniqo_rx_isolation"],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Adds optional co-doctor / consultant credentials to local doctor profile table.
    pub fn migrate_to_v19(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        let has_co_doc: bool = tx
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('local_doctor_profile') WHERE name='co_doctor_name'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map(|c| c > 0)
            .unwrap_or(false);

        if !has_co_doc {
            tx.execute_batch(MIGRATION_V19_SQL)?;
        }
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![19, "doctor_profile_co_doctor_v19", "v19_co_doctor_fields"],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn migrate_to_v20(conn: &mut Connection) -> Result<(), MigrationError> {
        let tx = conn.transaction()?;
        let has_col: bool = tx
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('local_doctor_profile') WHERE name='co_doctors_json'",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map(|c| c > 0)
            .unwrap_or(false);

        if !has_col {
            tx.execute_batch(MIGRATION_V20_SQL)?;
        }
        tx.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (?1, ?2, ?3)",
            params![20, "doctor_profile_co_doctors_v20", "v20_co_doctors_json"],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn scan_and_record_prescription_anomalies_tx(
        tx: &rusqlite::Transaction<'_>,
        clinic_filter: Option<&str>,
    ) -> Result<(), MigrationError> {
        // 1. Cross-patient or cross-clinic consultation linkage
        {
            let mut stmt = tx.prepare(
                r#"
                SELECT
                    rx.id,
                    rx.clinic_id,
                    rx.consultation_id,
                    rx.patient_id,
                    c.patient_id
                FROM local_prescriptions rx
                JOIN local_consultations c
                  ON (c.id = rx.consultation_id OR c.server_id = rx.consultation_id)
                WHERE (?1 IS NULL OR rx.clinic_id = ?1)
                  AND (
                      c.clinic_id != rx.clinic_id
                      OR (
                          c.patient_id != rx.patient_id
                          AND NOT EXISTS (
                              SELECT 1 FROM local_patients p
                              WHERE p.clinic_id = rx.clinic_id
                                AND rx.patient_id IN (p.id, COALESCE(p.patient_code, ''), COALESCE(p.server_id, ''))
                                AND c.patient_id IN (p.id, COALESCE(p.patient_code, ''), COALESCE(p.server_id, ''))
                          )
                      )
                  )
                "#,
            )?;
            let rows = stmt.query_map(params![clinic_filter], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?;
            for row in rows {
                let (rx_id, cid, cons_id, rx_pid, cons_pid) = row?;
                let details = format!(
                    "Prescription '{}' (patient '{}') references consultation '{}' owned by patient '{}'",
                    rx_id, rx_pid, cons_id, cons_pid
                );
                let audit_id = format!("audit_{}_{}_OWNER_MISMATCH", cid, rx_id);
                tx.execute(
                    r#"
                    INSERT OR IGNORE INTO local_data_integrity_audit (
                        id, clinic_id, prescription_id, consultation_id,
                        prescription_patient_id, consultation_patient_id, issue_type, details
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'CONSULTATION_OWNER_MISMATCH', ?7)
                    "#,
                    params![audit_id, cid, rx_id, cons_id, rx_pid, cons_pid, details],
                )?;
            }
        }

        // 2. Missing referenced consultation
        {
            let mut stmt = tx.prepare(
                r#"
                SELECT rx.id, rx.clinic_id, rx.consultation_id, rx.patient_id
                FROM local_prescriptions rx
                WHERE (?1 IS NULL OR rx.clinic_id = ?1)
                  AND NOT EXISTS (
                      SELECT 1 FROM local_consultations c
                      WHERE (c.id = rx.consultation_id OR c.server_id = rx.consultation_id)
                        AND c.clinic_id = rx.clinic_id
                  )
                "#,
            )?;
            let rows = stmt.query_map(params![clinic_filter], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?;
            for row in rows {
                let (rx_id, cid, cons_id, rx_pid) = row?;
                let details = format!(
                    "Prescription '{}' (patient '{}') references missing consultation '{}'",
                    rx_id, rx_pid, cons_id
                );
                let audit_id = format!("audit_{}_{}_MISSING_CONSULTATION", cid, rx_id);
                tx.execute(
                    r#"
                    INSERT OR IGNORE INTO local_data_integrity_audit (
                        id, clinic_id, prescription_id, consultation_id,
                        prescription_patient_id, consultation_patient_id, issue_type, details
                    ) VALUES (?1, ?2, ?3, ?4, ?5, NULL, 'MISSING_CONSULTATION', ?6)
                    "#,
                    params![audit_id, cid, rx_id, cons_id, rx_pid, details],
                )?;
            }
        }

        // 3. Multiple prescriptions linked to the same patient-facing prescription_number across different patients
        {
            let mut stmt = tx.prepare(
                r#"
                SELECT a.id, a.clinic_id, a.consultation_id, a.patient_id, b.patient_id, a.prescription_number
                FROM local_prescriptions a
                JOIN local_prescriptions b
                  ON a.clinic_id = b.clinic_id
                 AND a.prescription_number = b.prescription_number
                 AND a.id != b.id
                 AND a.patient_id != b.patient_id
                WHERE (?1 IS NULL OR a.clinic_id = ?1)
                  AND NOT EXISTS (
                      SELECT 1 FROM local_patients p
                      WHERE p.clinic_id = a.clinic_id
                        AND a.patient_id IN (p.id, COALESCE(p.patient_code, ''), COALESCE(p.server_id, ''))
                        AND b.patient_id IN (p.id, COALESCE(p.patient_code, ''), COALESCE(p.server_id, ''))
                  )
                "#,
            )?;
            let rows = stmt.query_map(params![clinic_filter], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })?;
            for row in rows {
                let (rx_id, cid, cons_id, pid_a, pid_b, rx_num) = row?;
                let details = format!(
                    "Prescription '{}' shares RX number '{}' across distinct patients '{}' and '{}'",
                    rx_id, rx_num, pid_a, pid_b
                );
                let audit_id = format!("audit_{}_{}_CROSS_PATIENT_RX_NUMBER", cid, rx_id);
                tx.execute(
                    r#"
                    INSERT OR IGNORE INTO local_data_integrity_audit (
                        id, clinic_id, prescription_id, consultation_id,
                        prescription_patient_id, consultation_patient_id, issue_type, details
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'CROSS_PATIENT_RX_NUMBER', ?7)
                    "#,
                    params![audit_id, cid, rx_id, cons_id, pid_a, pid_b, details],
                )?;
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn get_foreign_keys_status(conn: &Connection) -> i32 {
        conn.query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn test_migration_failure_restores_foreign_keys_and_rolls_back() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        assert_eq!(get_foreign_keys_status(&conn), 1);

        let dek = DatabaseEncryptionKey::new([0x42u8; 32]);

        // 1. Manually insert an unsupported future version in schema_migrations table
        conn.execute(CREATE_MIGRATIONS_TABLE, []).unwrap();
        conn.execute(
            "INSERT INTO schema_migrations (version, name, checksum) VALUES (99, 'future_version', 'checksum99')",
            [],
        )
        .unwrap();

        // 2. Run migrations - should fail due to unsupported version
        let result = MigrationRunner::run_migrations(&mut conn, &dek);
        assert!(matches!(
            result,
            Err(MigrationError::UnsupportedSchemaVersion(99))
        ));

        // 3. Verify foreign_keys pragma is restored to 1 (ON) even on failure path
        assert_eq!(
            get_foreign_keys_status(&conn),
            1,
            "foreign_keys pragma must be restored to ON on failure"
        );

        // 4. Verify connection remains healthy and safe for subsequent queries
        let count: i32 = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_successful_migrations_preserve_foreign_keys_on() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        assert_eq!(get_foreign_keys_status(&conn), 1);

        let dek = DatabaseEncryptionKey::new([0x55u8; 32]);
        MigrationRunner::run_migrations(&mut conn, &dek).expect("migrations succeed");

        assert_eq!(
            get_foreign_keys_status(&conn),
            1,
            "foreign_keys pragma must remain ON after successful migrations"
        );
    }

    #[test]
    fn test_migration_v5_creates_catalogue_cache() {
        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0x77u8; 32]);
        MigrationRunner::run_migrations(&mut conn, &dek).expect("migrations succeed");

        let max_version: i32 = conn
            .query_row(
                "SELECT MAX(version) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(max_version >= 11);

        let v7_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 7)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v7_exists, "Migration v7 must exist after running migrations");

        let v8_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 8)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v8_exists, "Migration v8 must exist after running migrations");

        let v10_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 10)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v10_exists, "Migration v10 must exist after running migrations");

        let v11_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 11)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v11_exists, "Migration v11 must exist after running migrations");

        let table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_catalogue_cache_v1')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!table_exists, "local_catalogue_cache_v1 table must be purged after v11 migration");

        let clinic_table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_clinic_profile')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(clinic_table_exists, "local_clinic_profile table must exist after v6 migration");

        let doctor_table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_doctor_profile')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(doctor_table_exists, "local_doctor_profile table must exist after v8 migration");

        let clinical_lib_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_clinical_library_v1')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(clinical_lib_exists, "local_clinical_library_v1 table must exist after v10 migration");

        let v12_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 12)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v12_exists, "Migration v12 must exist after running migrations");

        let v13_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 13)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(v13_exists, "Migration v13 must exist after running migrations");

        let idempotency_table_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_mutation_idempotency')",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(idempotency_table_exists, "local_mutation_idempotency table must exist after v13 migration");
    }

    #[test]
    fn test_migration_v13_creates_missing_idempotency_table_on_existing_v12_database() {
        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0x88u8; 32]);

        // 1. Run migrations to setup initial database
        MigrationRunner::run_migrations(&mut conn, &dek).expect("initial migrations succeed");

        // 2. Simulate existing v1.0.2 database:
        // - schema version is 12 (delete version 13 from schema_migrations)
        // - local_mutation_idempotency is dropped/missing
        // - local_seq_counters is present and seeded with patients up to AAA-0015
        conn.execute("DELETE FROM schema_migrations WHERE version >= 13", []).unwrap();
        conn.execute("DROP TABLE IF EXISTS local_mutation_idempotency", []).unwrap();

        let clinic_id = "clinic_v13_sim";

        // Seed sequence counter at 15
        conn.execute(
            "INSERT INTO local_seq_counters (clinic_id, sequence_name, last_seq) VALUES (?1, 'patient', 15)",
            params![clinic_id],
        ).unwrap();

        // Verify state before running migration V13:
        let max_ver: i32 = conn.query_row("SELECT MAX(version) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(max_ver, 12, "Database must be simulated at schema version 12");

        let has_idempotency_before: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_mutation_idempotency')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!has_idempotency_before, "local_mutation_idempotency must be missing before V13");

        // 3. Run migrations — V13 must detect missing version 13 and execute cleanly
        MigrationRunner::run_migrations(&mut conn, &dek).expect("migration to V13 succeeds");

        // 4. Verify version 13 (and V14 upgrade) recorded and table created
        let max_ver_after: i32 = conn.query_row("SELECT MAX(version) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert!(max_ver_after >= 13, "Schema version must be at least 13 after migration (got {max_ver_after})");

        let v13_recorded_after: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 13)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(v13_recorded_after, "Schema version 13 must now exist");

        let has_idempotency_after: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_mutation_idempotency')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(has_idempotency_after, "local_mutation_idempotency table must now exist");

        // Verify existing sequence counter state was preserved
        let seq_preserved: u32 = conn
            .query_row(
                "SELECT last_seq FROM local_seq_counters WHERE clinic_id = ?1 AND sequence_name = 'patient'",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(seq_preserved, 15, "Sequence counter must remain preserved");

        // 5. Test patient creation for pappu with AAA-0016 and client mutation ID
        use crate::db::operations::DbOperations;
        let next_code = DbOperations::get_next_patient_code(&mut conn, clinic_id).unwrap();
        assert_eq!(next_code, "AAA-0016");

        let pappu_res = DbOperations::insert_patient_ext(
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
            Some("mut_pappu_v13_client_mutation_id"),
        );
        assert!(pappu_res.is_ok(), "Patient pappu creation must succeed with V13 idempotency: {:?}", pappu_res.err());
        let saved_pappu = pappu_res.unwrap();
        assert_eq!(saved_pappu.patient_code, "AAA-0016");

        // 6. Retry the same save and verify idempotency returns existing patient (no duplicates)
        let retry_pappu = DbOperations::insert_patient_ext(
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
            Some("mut_pappu_v13_client_mutation_id"),
        ).expect("Retry succeeds idempotently");
        assert_eq!(retry_pappu.id, saved_pappu.id, "Retry must return identical patient ID");

        // Verify idempotency record in local_mutation_idempotency table
        let (idem_entity_id, idem_code): (String, String) = conn
            .query_row(
                "SELECT entity_id, patient_code FROM local_mutation_idempotency WHERE clinic_id = ?1 AND idempotency_key = ?2",
                params![clinic_id, "mut_pappu_v13_client_mutation_id"],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(idem_entity_id, saved_pappu.id);
        assert_eq!(idem_code, "AAA-0016");
    }

    #[test]
    fn test_failed_migration_does_not_record_version_13() {
        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0x99u8; 32]);

        // Run migrations up to v12
        MigrationRunner::run_migrations(&mut conn, &dek).expect("initial migrations succeed");
        conn.execute("DELETE FROM schema_migrations WHERE version >= 13", []).unwrap();

        // Create a conflicting object named local_mutation_idempotency (e.g. as a view) that causes CREATE TABLE to fail
        conn.execute("DROP TABLE IF EXISTS local_mutation_idempotency", []).unwrap();
        conn.execute("CREATE VIEW local_mutation_idempotency AS SELECT 1 AS dummy", []).unwrap();

        // Now run migration with a statement that will fail
        let run_res = (|| -> Result<(), MigrationError> {
            let tx = conn.transaction()?;
            // Trying to create a table with same name as existing view will fail in SQLite
            tx.execute_batch("CREATE TABLE local_mutation_idempotency (dummy TEXT PRIMARY KEY);")?;
            tx.execute(
                "INSERT INTO schema_migrations (version, name, checksum) VALUES (13, 'patient_mutation_idempotency', 'v13_fail_test')",
                [],
            )?;
            tx.commit()?;
            Ok(())
        })();

        assert!(run_res.is_err(), "Conflicting object must cause migration transaction to fail");

        // Verify version 13 was rolled back and is NOT in schema_migrations
        let v13_recorded: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 13)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!v13_recorded, "Version 13 must NOT be recorded when migration fails");
    }

    #[test]
    fn test_migration_v14_upgrades_v13_backfills_phone_hmac_counters_and_indexes() {
        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0xAAu8; 32]);

        // 1. Simulate an existing v1.0.4 (V13) database before V14 exists
        conn.execute(CREATE_MIGRATIONS_TABLE, []).unwrap();
        let mut init_conn = Connection::open_in_memory().unwrap();
        MigrationRunner::run_migrations(&mut init_conn, &dek).unwrap();
        drop(init_conn);

        MigrationRunner::run_migrations(&mut conn, &dek).unwrap();
        // Roll back V14 state to simulate upgrading from V13
        conn.execute("DELETE FROM schema_migrations WHERE version = 14", []).unwrap();
        conn.execute_batch(
            r#"
            DROP TRIGGER IF EXISTS trg_consultations_last_visit_ai;
            DROP TRIGGER IF EXISTS trg_consultations_last_visit_au;
            DROP TRIGGER IF EXISTS trg_prescriptions_last_visit_ai;
            DROP TRIGGER IF EXISTS trg_prescriptions_last_visit_au;
            DROP TRIGGER IF EXISTS trg_clinical_lib_fts_ai;
            DROP TRIGGER IF EXISTS trg_clinical_lib_fts_au;
            DROP TRIGGER IF EXISTS trg_clinical_lib_fts_ad;
            DROP TRIGGER IF EXISTS trg_inventory_stock_fts_ai;
            DROP TRIGGER IF EXISTS trg_inventory_stock_fts_au;
            DROP TRIGGER IF EXISTS trg_inventory_stock_fts_ad;
            DROP TABLE IF EXISTS local_clinical_library_fts;
            DROP TABLE IF EXISTS local_inventory_stock_fts;
            DROP INDEX IF EXISTS idx_patients_v14_created;
            DROP INDEX IF EXISTS idx_patients_v14_last_visit;
            DROP INDEX IF EXISTS idx_patients_v14_phone_hmac;
            DROP INDEX IF EXISTS idx_patients_v14_server_id;
            "#,
        )
        .unwrap();

        // Insert a V13-style patient with cleared phone_hmac/last_visit/allergy/condition metadata
        let demo = PatientDemographics {
            name: "Legacy V13 Patient".to_string(),
            phone: "+91 98220-11223".to_string(),
            gender: "Female".to_string(),
            date_of_birth: Some("1990-01-10".to_string()),
            age: 36,
            allergies: vec!["Penicillin".to_string()],
            conditions: vec!["Asthma".to_string(), "Rhinitis".to_string()],
            sensitive_notes: None,
        };
        let (enc, nonce) = encrypt_payload(&dek.key, &serde_json::to_vec(&demo).unwrap()).unwrap();
        conn.execute(
            r#"
            INSERT INTO local_patients (
                id, clinic_id, patient_code, encrypted_demographics, nonce, sync_status,
                phone_hmac, last_visit_at, has_allergy, condition_count
            ) VALUES ('legacy_p1', 'clinic_legacy', 'AAA-0042', ?1, ?2, 'LOCAL_ONLY', NULL, NULL, 0, 0)
            "#,
            params![enc, nonce],
        )
        .unwrap();
        conn.execute("DELETE FROM local_seq_counters WHERE clinic_id = 'clinic_legacy'", []).unwrap();

        // Insert a finalized consultation for this legacy patient
        let (enc_c, nonce_c) = encrypt_payload(
            &dek.key,
            &serde_json::to_vec(&ClinicalData {
                chief_complaint: "Fever".to_string(),
                diagnosis: "Viral".to_string(),
                clinical_snapshot_json: None,
            })
            .unwrap(),
        )
        .unwrap();
        conn.execute(
            r#"
            INSERT INTO local_consultations (
                id, clinic_id, patient_id, doctor_id, consultation_date, status,
                encrypted_clinical_data, nonce, sync_status
            ) VALUES ('legacy_c1', 'clinic_legacy', 'legacy_p1', 'doc1', '2026-11-20', 'FINALIZED', ?1, ?2, 'LOCAL_ONLY')
            "#,
            params![enc_c, nonce_c],
        )
        .unwrap();

        // Run V14 migration again
        MigrationRunner::run_migrations(&mut conn, &dek).expect("V14 migration succeeds cleanly");

        let max_ver: i32 = conn
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(max_ver, 24);
        let v14_recorded: bool = conn
            .query_row("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 14)", [], |r| r.get(0))
            .unwrap();
        assert!(v14_recorded);

        // Verify phone_hmac, has_allergy, condition_count, and last_visit_at were backfilled
        let (hmac_blob, last_visit, has_allergy, cond_count): (Option<Vec<u8>>, Option<String>, i64, i64) = conn
            .query_row(
                "SELECT phone_hmac, last_visit_at, has_allergy, condition_count FROM local_patients WHERE id = 'legacy_p1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        let expected_hmac = compute_phone_hmac(&dek.key, "9822011223").unwrap();
        assert_eq!(hmac_blob, expected_hmac);
        assert_eq!(last_visit.as_deref(), Some("2026-11-20"));
        assert_eq!(has_allergy, 1);
        assert_eq!(cond_count, 2);

        // Verify local_seq_counters was seeded at 42
        let seeded_seq: u32 = conn
            .query_row(
                "SELECT last_seq FROM local_seq_counters WHERE clinic_id = 'clinic_legacy' AND sequence_name = 'patient'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(seeded_seq, 42);
    }

    #[test]
    fn test_migration_v14_v13_records_interruption_recovery_idempotency_and_fts5_triggers() {
        use crate::db::operations::DbOperations;
        use crate::db::schema::{SaveInvoiceArgs, InvoiceItem, SaveClinicalMedicineArgs};

        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0x31u8; 32]);

        // 1. Initialize schema through V14 then downgrade back to exact V13 state with populated legacy data
        MigrationRunner::run_migrations(&mut conn, &dek).unwrap();
        conn.execute_batch(
            r#"
            DELETE FROM schema_migrations WHERE version >= 14;
            DROP TRIGGER IF EXISTS trg_consultations_last_visit_ai;
            DROP TRIGGER IF EXISTS trg_consultations_last_visit_au;
            DROP TRIGGER IF EXISTS trg_prescriptions_last_visit_ai;
            DROP TRIGGER IF EXISTS trg_prescriptions_last_visit_au;
            DROP TRIGGER IF EXISTS trg_clinical_lib_fts_ai;
            DROP TRIGGER IF EXISTS trg_clinical_lib_fts_au;
            DROP TRIGGER IF EXISTS trg_clinical_lib_fts_ad;
            DROP TRIGGER IF EXISTS trg_inventory_stock_fts_ai;
            DROP TRIGGER IF EXISTS trg_inventory_stock_fts_au;
            DROP TRIGGER IF EXISTS trg_inventory_stock_fts_ad;
            DROP TABLE IF EXISTS local_clinical_library_fts;
            DROP TABLE IF EXISTS local_inventory_stock_fts;
            "#,
        )
        .unwrap();

        let clinic_id = "clinic_v13_real";
        let (enc_p1, nonce_p1) = encrypt_payload(
            &dek.key,
            &serde_json::to_vec(&PatientDemographics {
                name: "Meera Deshmukh".to_string(),
                phone: "+91 98220-11223".to_string(),
                gender: "Female".to_string(),
                date_of_birth: Some("1991-03-14".to_string()),
                age: 35,
                allergies: vec!["Sulfa".to_string()],
                conditions: vec!["Asthma".to_string()],
                sensitive_notes: Some("{\"address\":\"Pune\"}".to_string()),
            })
            .unwrap(),
        )
        .unwrap();
        let (enc_p2, nonce_p2) = encrypt_payload(
            &dek.key,
            &serde_json::to_vec(&PatientDemographics {
                name: "Arjun Joshi".to_string(),
                phone: "09111223344".to_string(),
                gender: "Male".to_string(),
                date_of_birth: None,
                age: 40,
                allergies: vec!["NKDA".to_string()],
                conditions: vec![],
                sensitive_notes: None,
            })
            .unwrap(),
        )
        .unwrap();

        conn.execute(
            r#"
            INSERT INTO local_patients (
                id, clinic_id, patient_code, encrypted_demographics, nonce,
                sync_status, phone_hmac, last_visit_at, has_allergy, condition_count
            ) VALUES ('pat_v13_1', ?1, 'AAA-0007', ?2, ?3, 'LOCAL_ONLY', NULL, NULL, 0, 0)
            "#,
            params![clinic_id, enc_p1, nonce_p1],
        )
        .unwrap();
        conn.execute(
            r#"
            INSERT INTO local_patients (
                id, clinic_id, patient_code, encrypted_demographics, nonce,
                sync_status, phone_hmac, last_visit_at, has_allergy, condition_count
            ) VALUES ('pat_v13_2', ?1, 'AAA-0042', ?2, ?3, 'LOCAL_ONLY', NULL, NULL, 0, 0)
            "#,
            params![clinic_id, enc_p2, nonce_p2],
        )
        .unwrap();
        conn.execute("DELETE FROM local_seq_counters WHERE clinic_id = ?1", params![clinic_id]).unwrap();

        let (enc_c1, nonce_c1) = encrypt_payload(
            &dek.key,
            &serde_json::to_vec(&ClinicalData {
                chief_complaint: "Wheezing".to_string(),
                diagnosis: "Bronchospasm".to_string(),
                clinical_snapshot_json: None,
            })
            .unwrap(),
        )
        .unwrap();
        conn.execute(
            r#"
            INSERT INTO local_consultations (
                id, clinic_id, patient_id, doctor_id, consultation_date, status,
                encrypted_clinical_data, nonce, sync_status
            ) VALUES ('con_v13_1', ?1, 'pat_v13_1', 'doc1', '2026-11-18T10:30', 'FINALIZED', ?2, ?3, 'LOCAL_ONLY')
            "#,
            params![clinic_id, enc_c1, nonce_c1],
        )
        .unwrap();

        let (enc_rx, nonce_rx) = encrypt_payload(&dek.key, br#"[{"name":"Salbutamol"}]"#).unwrap();
        conn.execute(
            r#"
            INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id, prescription_number,
                revision_number, status, encrypted_items, nonce, sync_status
            ) VALUES ('rx_v13_1', ?1, 'con_v13_1', 'pat_v13_1', 'doc1', 'RX-V13-1', 1, 'ACTIVE', ?2, ?3, 'LOCAL_ONLY')
            "#,
            params![clinic_id, enc_rx, nonce_rx],
        )
        .unwrap();

        let inv_id = DbOperations::save_invoice(
            &mut conn,
            &dek,
            "doc1",
            SaveInvoiceArgs {
                id: None,
                clinic_id: clinic_id.to_string(),
                patient_id: "pat_v13_1".to_string(),
                consultation_id: Some("con_v13_1".to_string()),
                invoice_number: "INV-2026-0007".to_string(),
                invoice_date: "2026-11-18".to_string(),
                status: Some("FINALIZED".to_string()),
                payment_status: Some("PAID".to_string()),
                amount_paid_paise: None,
                items: vec![InvoiceItem {
                    description: "OPD".to_string(),
                    quantity: 1,
                    unit_price_paise: 70000,
                    total_paise: 70000,
                category: Some("All Other Charges".to_string()),
                }],
                discount_paise: Some(0),
                tax_rate_percent: Some(0.0),
                notes: None,
            },
        )
        .unwrap();

        // Seed V13 clinical library & inventory stock BEFORE V14 triggers/FTS exist
        conn.execute(
            r#"
            INSERT INTO local_clinical_library_v1 (id, clinic_id, name, generic_name, strength, formulation, is_active)
            VALUES ('lib_v13_1', ?1, 'Deriphyllin Retard', 'Etofylline + Theophylline', '150mg', 'Tablet', 1)
            "#,
            params![clinic_id],
        )
        .unwrap();
        conn.execute(
            r#"
            INSERT INTO local_inventory_stock_v1 (id, clinic_id, product_name, unit, company, quantity, value)
            VALUES ('stk_v13_1', ?1, 'ASTHALIN INHALER', 'INHALER', 'CIPLA', 12, 1800.0)
            "#,
            params![clinic_id],
        )
        .unwrap();

        // 2. Simulate interrupted migration transaction rollback before completion
        {
            let tx = conn.transaction().unwrap();
            tx.execute_batch(MIGRATION_V14_SQL).unwrap();
            drop(tx); // explicit rollback before schema_migrations commit
        }
        let v14_exists_after_abort: bool = conn
            .query_row("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 14)", [], |r| r.get(0))
            .unwrap();
        assert!(!v14_exists_after_abort, "Rolled-back migration must not mark version 14");

        // 3. Recovery run_migrations + idempotency runs (3x total)
        MigrationRunner::run_migrations(&mut conn, &dek).expect("V14 recovery succeeds");
        MigrationRunner::run_migrations(&mut conn, &dek).expect("V14 idempotent rerun #1 succeeds");
        MigrationRunner::run_migrations(&mut conn, &dek).expect("V14 idempotent rerun #2 succeeds");

        // Verify all existing records intact & patient codes unchanged
        let patients = DbOperations::get_patients(&conn, &dek, clinic_id).unwrap();
        assert_eq!(patients.len(), 2);
        let p1 = patients.iter().find(|p| p.id == "pat_v13_1").unwrap();
        let p2 = patients.iter().find(|p| p.id == "pat_v13_2").unwrap();
        assert_eq!(p1.patient_code, "AAA-0007");
        assert_eq!(p2.patient_code, "AAA-0042");
        assert_eq!(p1.last_visit.as_deref(), Some("2026-11-18T10:30"));

        let consults = DbOperations::get_consultations(&conn, &dek, clinic_id, Some("pat_v13_1")).unwrap();
        assert_eq!(consults.len(), 1);
        assert_eq!(consults[0].diagnosis, "Bronchospasm");

        let rxs = DbOperations::get_prescriptions(&conn, &dek, clinic_id, Some("pat_v13_1")).unwrap();
        assert_eq!(rxs.len(), 1);
        assert_eq!(rxs[0].prescription_number, "RX-V13-1");

        let inv = DbOperations::get_invoice_by_id(&conn, &dek, clinic_id, &inv_id).unwrap().unwrap();
        assert_eq!(inv.invoice_number, "INV-2026-0007");
        assert_eq!(inv.total_paise, 70000);

        // Verify phone_hmac backfill & key stability
        let p2_hmac: Option<Vec<u8>> = conn
            .query_row("SELECT phone_hmac FROM local_patients WHERE id = 'pat_v13_2'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(p2_hmac, compute_phone_hmac(&dek.key, "+91 91112 23344").unwrap());

        // Verify FTS5 & trigger consistency without duplicates across inserts, updates, deletes
        let lib_fts_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_clinical_library_fts WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(lib_fts_count, 1);

        DbOperations::save_clinical_library_item(
            &mut conn,
            clinic_id,
            SaveClinicalMedicineArgs {
                id: Some("lib_v13_1".to_string()),
                clinic_id: clinic_id.to_string(),
                name: "Deriphyllin Retard Updated".to_string(),
                generic_name: Some("Etofylline + Theophylline".to_string()),
                brand_name: None,
                composition: None,
                strength: "300mg".to_string(),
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
        let lib_fts_after_update: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_clinical_library_fts WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(lib_fts_after_update, 1, "Update must not create duplicate FTS5 entries");

        conn.execute("DELETE FROM local_inventory_stock_v1 WHERE id = 'stk_v13_1'", []).unwrap();
        let stk_fts_after_delete: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_inventory_stock_fts WHERE clinic_id = ?1",
                params![clinic_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stk_fts_after_delete, 0, "Delete trigger must purge removed stock items from FTS5");
    }

    #[test]
    fn test_migration_v16_preserves_existing_opd_records_and_enables_ipd() {
        use crate::db::operations::DbOperations;
        use crate::db::schema::AdmitPatientToIpdArgs;

        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0x41u8; 32]);

        MigrationRunner::run_migrations(&mut conn, &dek).unwrap();
        let clinic_id = "clinic_v16_upgrade";
        let opd = DbOperations::insert_patient_ext(
            &mut conn,
            &dek,
            clinic_id,
            "AAA-0001",
            "Existing OPD Patient",
            "9822000111",
            "Female",
            None,
            41,
            &[],
            &[],
            None,
            None,
        )
        .unwrap();

        // Simulate a V15 database before V16/V17 were applied
        conn.execute("DELETE FROM schema_migrations WHERE version >= 16", []).unwrap();
        MigrationRunner::run_migrations(&mut conn, &dek).unwrap();
        MigrationRunner::run_migrations(&mut conn, &dek).unwrap(); // idempotent rerun

        let preserved = DbOperations::get_patient_by_identifier(&conn, &dek, clinic_id, &opd.id)
            .unwrap()
            .unwrap();
        assert_eq!(preserved.name, "Existing OPD Patient");
        assert!(preserved.uhid.is_none());
        assert!(preserved.ipd_status.is_none());

        let adm = DbOperations::admit_patient_to_ipd(
            &mut conn,
            &dek,
            AdmitPatientToIpdArgs {
                clinic_id: clinic_id.to_string(),
                patient_id: opd.id,
                admission_date: "2026-11-29T10:30".to_string(),
                admission_reason: "Post-upgrade IPD observation".to_string(),
                diagnosis: "Observation".to_string(),
                attending_doctor_id: None,
                attending_doctor_name: "Dr. Naik".to_string(),
                attending_doctor_qualification: None,
                attending_doctor_registration: None,
                department: "General Medicine".to_string(),
                ward: "Ward 1".to_string(),
                room: "101".to_string(),
                bed: "1".to_string(),
                clinical_notes: None,
                additional_doctors: Vec::new(),
                referral_type: None,
                referred_doctor_name: None,
            },
        )
        .unwrap();
        assert!(adm.uhid.starts_with("HMS") && !adm.uhid.contains('-'));
        assert!(!adm.admission_number.contains('-') && adm.admission_number.len() == 10);
        assert_eq!(adm.status, "UNDER_TREATMENT");
    }

    #[test]
    fn test_migration_v18_audits_legacy_anomalies_without_deletion_and_enforces_triggers() {
        use crate::db::operations::DbOperations;
        let mut conn = Connection::open_in_memory().unwrap();
        let dek = DatabaseEncryptionKey::new([0x77u8; 32]);

        MigrationRunner::run_migrations(&mut conn, &dek).unwrap();
        let clinic_id = "clinic_v18_audit";
        let pat_a = DbOperations::insert_patient(
            &mut conn, &dek, clinic_id, "AAA-0101", "Legacy Patient A", "9800001001",
            "Male", None, 35, &[], &[], None,
        ).unwrap();
        let pat_b = DbOperations::insert_patient(
            &mut conn, &dek, clinic_id, "AAA-0102", "Legacy Patient B", "9800001002",
            "Female", None, 29, &[], &[], None,
        ).unwrap();
        let consult_b = DbOperations::insert_consultation(
            &mut conn, &dek, clinic_id, &pat_b, "doc_1", "2026-11-28", "Cough", "URI", None,
        ).unwrap();

        // Simulate pre-V18 legacy DB before triggers existed
        conn.execute("DELETE FROM schema_migrations WHERE version = 18", []).unwrap();
        conn.execute_batch(
            "DROP TRIGGER IF EXISTS trg_prescriptions_v18_ownership_immutable;
             DROP TRIGGER IF EXISTS trg_consultations_v18_ownership_immutable;
             DROP TRIGGER IF EXISTS trg_prescriptions_v18_match_consultation_owner;"
        ).unwrap();

        let (enc_items, nonce) = encrypt_payload(&dek.key, br#"[{"id":1,"name":"Paracetamol"}]"#).unwrap();
        conn.execute(
            "INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce, sync_status, local_version
             ) VALUES ('rx_legacy_mismatch', ?1, ?2, ?3, 'doc_1', 'RX-LEGACY-1', 1, 'ACTIVE', ?4, ?5, 'LOCAL_ONLY', 1)",
            params![clinic_id, consult_b, pat_a, enc_items, nonce],
        ).unwrap();

        // Run V18 migration: must preserve the legacy row AND record the anomaly in local_data_integrity_audit
        MigrationRunner::run_migrations(&mut conn, &dek).unwrap();

        let preserved_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM local_prescriptions WHERE id = 'rx_legacy_mismatch' AND patient_id = ?1",
                params![pat_a],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(preserved_count, 1, "Legacy prescription must NEVER be deleted or auto-reassigned");

        let audit_entries = DbOperations::audit_prescription_integrity(&mut conn, clinic_id).unwrap();
        assert_eq!(audit_entries.len(), 1);
        assert_eq!(audit_entries[0].prescription_id, "rx_legacy_mismatch");
        assert_eq!(audit_entries[0].issue_type, "CONSULTATION_OWNER_MISMATCH");

        // Post-V18 trigger enforcement: SQLite rejects cross-patient UPDATE & mismatched INSERT
        let trigger_update_err = conn.execute(
            "UPDATE local_prescriptions SET patient_id = ?1 WHERE id = 'rx_legacy_mismatch'",
            params![pat_b],
        );
        assert!(trigger_update_err.is_err(), "V18 trigger must block mutating prescription.patient_id");

        let trigger_insert_err = conn.execute(
            "INSERT INTO local_prescriptions (
                id, clinic_id, consultation_id, patient_id, doctor_id,
                prescription_number, revision_number, status, encrypted_items, nonce, sync_status, local_version
             ) VALUES ('rx_new_bad', ?1, ?2, ?3, 'doc_1', 'RX-BAD-2', 1, 'ACTIVE', ?4, ?5, 'LOCAL_ONLY', 1)",
            params![clinic_id, consult_b, pat_a, enc_items, nonce],
        );
        assert!(trigger_insert_err.is_err(), "V18 trigger must block inserting cross-patient prescription");
    }
}
