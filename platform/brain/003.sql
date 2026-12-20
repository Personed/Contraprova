-- PostgreSQL somente. O instalador provisiona vector. A migração roda sob o bloqueio de cp_version.
CREATE TABLE IF NOT EXISTS brain_decisions (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  author text NOT NULL,
  content text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  supersedes_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  document tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  embedding vector,
  model text,
  dimensions integer,
  PRIMARY KEY (workspace_id, project_id, id),
  UNIQUE (workspace_id, project_id, supersedes_id),
  FOREIGN KEY (workspace_id, project_id, supersedes_id)
    REFERENCES brain_decisions (workspace_id, project_id, id),
  CHECK ((supersedes_id IS NULL) = (revision = 1) AND supersedes_id IS DISTINCT FROM id),
  CHECK ((embedding IS NULL AND model IS NULL AND dimensions IS NULL) OR
         (embedding IS NOT NULL AND model IS NOT NULL AND dimensions IS NOT NULL
          AND dimensions = vector_dims(embedding)))
);
CREATE INDEX IF NOT EXISTS brain_decisions_text ON brain_decisions USING gin (document);
CREATE INDEX IF NOT EXISTS brain_decisions_vectors ON brain_decisions
  (workspace_id, project_id, model, dimensions) WHERE embedding IS NOT NULL;

CREATE TABLE IF NOT EXISTS brain_tasks (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  decision_id text NOT NULL,
  title text NOT NULL,
  priority integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  PRIMARY KEY (workspace_id, project_id, id),
  UNIQUE (workspace_id, project_id, id, decision_id),
  FOREIGN KEY (workspace_id, project_id, decision_id)
    REFERENCES brain_decisions (workspace_id, project_id, id)
);
CREATE INDEX IF NOT EXISTS brain_queue ON brain_tasks
  (workspace_id, project_id, priority DESC, created_at, id) WHERE status <> 'done';

CREATE TABLE IF NOT EXISTS brain_dependencies (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  task_id text NOT NULL,
  requires_id text NOT NULL CHECK (requires_id <> task_id),
  PRIMARY KEY (workspace_id, project_id, task_id, requires_id),
  FOREIGN KEY (workspace_id, project_id, task_id)
    REFERENCES brain_tasks (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id, requires_id)
    REFERENCES brain_tasks (workspace_id, project_id, id)
);

CREATE TABLE IF NOT EXISTS brain_locks (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  task_id text NOT NULL,
  holder text,
  generation integer NOT NULL CHECK (generation > 0),
  expires_at timestamptz,
  PRIMARY KEY (workspace_id, project_id, task_id),
  FOREIGN KEY (workspace_id, project_id, task_id)
    REFERENCES brain_tasks (workspace_id, project_id, id),
  CHECK ((holder IS NULL) = (expires_at IS NULL))
);

CREATE TABLE IF NOT EXISTS brain_checkpoints (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  id text NOT NULL,
  task_id text NOT NULL,
  decision_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  author text NOT NULL,
  generation integer NOT NULL CHECK (generation > 0),
  progress integer NOT NULL CHECK (progress BETWEEN 0 AND 100),
  summary text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  document tsvector GENERATED ALWAYS AS (to_tsvector('simple', summary)) STORED,
  embedding vector,
  model text,
  dimensions integer,
  PRIMARY KEY (workspace_id, project_id, id),
  UNIQUE (workspace_id, project_id, task_id, revision),
  FOREIGN KEY (workspace_id, project_id, task_id, decision_id)
    REFERENCES brain_tasks (workspace_id, project_id, id, decision_id),
  CHECK ((embedding IS NULL AND model IS NULL AND dimensions IS NULL) OR
         (embedding IS NOT NULL AND model IS NOT NULL AND dimensions IS NOT NULL
          AND dimensions = vector_dims(embedding)))
);
CREATE INDEX IF NOT EXISTS brain_checkpoints_text ON brain_checkpoints USING gin (document);
CREATE INDEX IF NOT EXISTS brain_checkpoints_vectors ON brain_checkpoints
  (workspace_id, project_id, model, dimensions) WHERE embedding IS NOT NULL;

-- Uma confirmação pertence à identidade autenticada, mesmo se a resposta se perder.
CREATE TABLE IF NOT EXISTS brain_operations (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  agent text NOT NULL,
  command text NOT NULL,
  operation_key text NOT NULL,
  payload jsonb NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (workspace_id, project_id, agent, command, operation_key)
);

CREATE OR REPLACE FUNCTION brain_preserve_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Histórico imutável do Brain' USING ERRCODE = '23514';
END
$$;
CREATE OR REPLACE TRIGGER brain_decisions_history BEFORE UPDATE OR DELETE ON brain_decisions
  FOR EACH ROW EXECUTE FUNCTION brain_preserve_history();
CREATE OR REPLACE TRIGGER brain_checkpoints_history BEFORE UPDATE OR DELETE ON brain_checkpoints
  FOR EACH ROW EXECUTE FUNCTION brain_preserve_history();

-- O domínio só cria arestas da tarefa nova para tarefas anteriores. Proteger também cargas em lote.
CREATE OR REPLACE FUNCTION brain_check_dependency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.requires_id
      UNION
      SELECT d.requires_id FROM brain_dependencies d JOIN ancestors a ON a.id=d.task_id
        WHERE d.workspace_id=NEW.workspace_id AND d.project_id=NEW.project_id
    )
    SELECT 1 FROM ancestors WHERE id=NEW.task_id
  ) THEN
    RAISE EXCEPTION 'Ciclo de dependências' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER brain_dependencies_cycle AFTER INSERT OR UPDATE ON brain_dependencies
  FOR EACH ROW EXECUTE FUNCTION brain_check_dependency();
