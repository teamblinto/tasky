# Nightly logical backup: pg_dump of the prod database to an R2 bucket
# (architecture.md §11, security.md §8.10). Runs as a Render cron job
# (render.yaml). Retention (30 days) is an R2 lifecycle rule on the bucket.
FROM postgres:19-alpine@sha256:cac45fb483caee3668946088a1c0532db89d5285c28dbfeac889b4068296e06f
RUN apk add --no-cache aws-cli
COPY backup.sh /usr/local/bin/backup.sh
USER postgres
CMD ["/usr/local/bin/backup.sh"]
