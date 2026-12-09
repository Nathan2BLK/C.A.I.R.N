// Schema migrations: pure upgrades plus a backup-first writer (docs/SPEC.md, "Versioning").
export { PACK_SCHEMA, migrateArtifactFile, migratePackManifest, packSchemaMajor } from './schema.mjs';
export { applyMigration, backupStamp, planMigration, revertMigration } from './write.mjs';
