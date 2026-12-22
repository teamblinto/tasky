ALTER TYPE "public"."audit_via" ADD VALUE 'ai';--> statement-breakpoint
CREATE TABLE "ai_run_events" (
	"run_id" text NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_run_events_run_id_seq_pk" PRIMARY KEY("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "ai_run_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"response" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_run_requests_kind_check" CHECK ("ai_run_requests"."kind" in ('start', 'result', 'input', 'tool')),
	CONSTRAINT "ai_run_requests_state_check" CHECK ("ai_run_requests"."state" in ('pending', 'approved', 'changes', 'stopped', 'answered', 'canceled'))
);
--> statement-breakpoint
CREATE TABLE "ai_runner_status" (
	"id" text PRIMARY KEY DEFAULT 'runner' NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	"version" text DEFAULT '' NOT NULL,
	"login" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"usage" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"paused_until" timestamp with time zone,
	"state" text DEFAULT 'ok' NOT NULL,
	CONSTRAINT "ai_runner_status_id_check" CHECK ("ai_runner_status"."id" = 'runner'),
	CONSTRAINT "ai_runner_status_state_check" CHECK ("ai_runner_status"."state" in ('ok', 'offline', 'login', 'limit'))
);
--> statement-breakpoint
CREATE TABLE "ai_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"task_id" text NOT NULL,
	"status_id" text NOT NULL,
	"state" text NOT NULL,
	"started_by" text,
	"config" jsonb,
	"session_id" text,
	"remote_session_id" text,
	"remote_url" text,
	"remote_state" text DEFAULT 'off' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"lease_token" text,
	"lease_until" timestamp with time zone,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"wait_reason" text,
	"result" jsonb,
	"error" jsonb,
	"usage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "ai_runs_state_check" CHECK ("ai_runs"."state" in ('awaiting_start', 'queued', 'running', 'awaiting_input', 'awaiting_approval', 'succeeded', 'failed', 'canceled')),
	CONSTRAINT "ai_runs_remote_state_check" CHECK ("ai_runs"."remote_state" in ('off', 'connected', 'unavailable')),
	CONSTRAINT "ai_runs_wait_reason_check" CHECK ("ai_runs"."wait_reason" in ('usage_limit', 'daily_limit', 'retry'))
);
--> statement-breakpoint
CREATE TABLE "project_workflows" (
	"project_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"instruction" text DEFAULT '' NOT NULL,
	"model" text,
	"daily_run_limit" integer DEFAULT 20 NOT NULL,
	"shell" boolean DEFAULT false NOT NULL,
	"network" text DEFAULT 'restricted' NOT NULL,
	"repo_url" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_workflows_daily_run_limit_check" CHECK ("project_workflows"."daily_run_limit" between 1 and 500),
	CONSTRAINT "project_workflows_network_check" CHECK ("project_workflows"."network" in ('restricted', 'open')),
	CONSTRAINT "project_workflows_check" CHECK (not ("project_workflows"."shell" and "project_workflows"."network" = 'open'))
);
--> statement-breakpoint
CREATE TABLE "workflow_stages" (
	"project_id" text NOT NULL,
	"status_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"mode" text DEFAULT 'manual' NOT NULL,
	"instruction" text DEFAULT '' NOT NULL,
	"approve_before" boolean DEFAULT false NOT NULL,
	"approve_after" boolean DEFAULT false NOT NULL,
	"model" text,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_stages_project_id_status_id_pk" PRIMARY KEY("project_id","status_id"),
	CONSTRAINT "workflow_stages_mode_check" CHECK ("workflow_stages"."mode" in ('ai', 'manual', 'off_path'))
);
--> statement-breakpoint
ALTER TABLE "ai_run_events" ADD CONSTRAINT "ai_run_events_run_id_ai_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ai_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_run_requests" ADD CONSTRAINT "ai_run_requests_run_id_ai_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ai_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_run_requests" ADD CONSTRAINT "ai_run_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_run_requests" ADD CONSTRAINT "ai_run_requests_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_started_by_user_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workflows" ADD CONSTRAINT "project_workflows_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workflows" ADD CONSTRAINT "project_workflows_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_workflows" ADD CONSTRAINT "project_workflows_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_stages" ADD CONSTRAINT "workflow_stages_project_id_project_workflows_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project_workflows"("project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_stages" ADD CONSTRAINT "workflow_stages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Moved here by hand, in this order: live edits lock tasks, then files, then activity, and the other way round deadlocks with them.
ALTER TABLE "files" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "activity" ADD COLUMN "run_id" text;--> statement-breakpoint
CREATE INDEX "ai_run_events_age" ON "ai_run_events" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_run_requests_one_pending" ON "ai_run_requests" USING btree ("run_id") WHERE "ai_run_requests"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "ai_run_requests_run" ON "ai_run_requests" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_runs_one_active_per_task" ON "ai_runs" USING btree ("task_id") WHERE "ai_runs"."state" in ('awaiting_start', 'queued', 'running', 'awaiting_input', 'awaiting_approval');--> statement-breakpoint
CREATE INDEX "ai_runs_due" ON "ai_runs" USING btree ("next_at") WHERE "ai_runs"."state" = 'queued';--> statement-breakpoint
CREATE INDEX "ai_runs_leased" ON "ai_runs" USING btree ("lease_until") WHERE "ai_runs"."lease_until" is not null;--> statement-breakpoint
CREATE INDEX "ai_runs_task" ON "ai_runs" USING btree ("task_id","created_at" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "ai_runs_project_day" ON "ai_runs" USING btree ("project_id","started_at");--> statement-breakpoint
ALTER TABLE "activity" ADD CONSTRAINT "activity_run_id_ai_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ai_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_run_id_ai_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ai_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_run_id_ai_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ai_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "activity_run" ON "activity" USING btree ("run_id") WHERE "activity"."run_id" is not null;--> statement-breakpoint
CREATE INDEX "comments_run" ON "comments" USING btree ("run_id") WHERE "comments"."run_id" is not null;--> statement-breakpoint
CREATE INDEX "files_run" ON "files" USING btree ("run_id") WHERE "files"."run_id" is not null;