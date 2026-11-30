# Nightly logical backup: pg_dump of the prod database to an R2 bucket
# (architecture.md §11, security.md §8.10). Runs as a Render cron job
# (render.yaml). Retention (30 days) is an R2 lifecycle rule on the bucket.
FROM postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d
RUN apk add --no-cache aws-cli
COPY backup.sh /usr/local/bin/backup.sh
USER postgres
CMD ["/usr/local/bin/backup.sh"]
