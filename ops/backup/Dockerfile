# Nightly backup: pg_dump and the uploaded files to an R2 bucket
# (architecture.md §11, security.md §8.10). Runs as a Render cron job and,
# on the Docker host, from .github/workflows/backup.yml. Dump retention
# (30 days) is an R2 lifecycle rule on the bucket.
FROM postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d
RUN apk add --no-cache aws-cli rclone
COPY backup.sh /usr/local/bin/backup.sh
USER postgres
CMD ["/usr/local/bin/backup.sh"]
