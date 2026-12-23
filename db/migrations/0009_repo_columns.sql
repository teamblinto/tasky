ALTER TABLE "project_workflows" DROP CONSTRAINT "project_workflows_check";--> statement-breakpoint
ALTER TABLE "project_workflows" ADD COLUMN "repo_stopped" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "repo" jsonb;--> statement-breakpoint
ALTER TABLE "workflow_stages" ADD COLUMN "repo_step" text;