# The light worker of the kind light-Pod measurements (pod-worker.ts), for
# measuring only. pod-worker-image.sh builds it from the one bundled file it
# makes, on the worker image's Bun base, and loads it into a kind cluster.
# Not an app image: no release, CI job or registry builds it.
ARG BUN_IMAGE
FROM ${BUN_IMAGE}
COPY pod-worker.js /app/pod-worker.js
# Numeric, so the Pod's runAsNonRoot can verify it without a passwd lookup.
USER 1000:1000
ENTRYPOINT ["bun", "/app/pod-worker.js"]
CMD ["--turn-sec", "30"]
