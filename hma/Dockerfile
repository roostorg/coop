FROM ghcr.io/meta/threatexchange/hma:1.2.3@sha256:24e6036e38d6ca003ff7bef9605b3dd9586c8dea1b0c063858d0a80eafa001cf

WORKDIR /app

COPY omm_config.py /app/omm_config.py
COPY local-entrypoint.sh /app/entrypoint.sh

# Make the entrypoint script executable
RUN chmod +x /app/entrypoint.sh

ENV OMM_CONFIG=/app/omm_config.py

ENTRYPOINT ["/app/entrypoint.sh"]
