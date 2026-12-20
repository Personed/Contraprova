-- O veredito continua em cp_items. O vínculo conserva somente as referências verificadas.
CREATE UNIQUE INDEX IF NOT EXISTS brain_checkpoint_decision ON brain_checkpoints
  (workspace_id,project_id,id,decision_id);

CREATE TABLE IF NOT EXISTS brain_proofs (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  author text NOT NULL,
  decision_id text NOT NULL,
  checkpoint_id text,
  run_id text NOT NULL,
  run_revision bigint NOT NULL CHECK (run_revision > 0),
  rule_id text NOT NULL,
  rule_revision text NOT NULL,
  case_id text,
  case_revision bigint CHECK (case_revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id, decision_id)
    REFERENCES brain_decisions (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id, checkpoint_id, decision_id)
    REFERENCES brain_checkpoints (workspace_id, project_id, id, decision_id),
  CHECK ((case_id IS NULL) = (case_revision IS NULL))
);
-- IDs vazios e revisão zero nunca são referências válidas. Evitar duplicatas mesmo
-- com caso ou checkpoint ausente, inclusive em instalações PostgreSQL 14.
CREATE UNIQUE INDEX IF NOT EXISTS brain_proof_identity ON brain_proofs
  (workspace_id, project_id, decision_id, COALESCE(checkpoint_id,''), run_id,
   COALESCE(case_id,''), COALESCE(case_revision,0));
CREATE INDEX IF NOT EXISTS cp_project_scope ON cp_items (id,scope) WHERE kind='project';
CREATE INDEX IF NOT EXISTS brain_proof_page ON brain_proofs (workspace_id, project_id, created_at DESC, id);
CREATE OR REPLACE TRIGGER brain_proofs_history BEFORE UPDATE OR DELETE ON brain_proofs
  FOR EACH ROW EXECUTE FUNCTION brain_preserve_history();
