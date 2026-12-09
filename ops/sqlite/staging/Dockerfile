FROM docker.io/library/python@sha256:a61cbd76a882645de7f91423329fe43a67eed60d7da24f9e5331414bb3618b20 AS sqlite-base

USER 0:0
COPY sqlite-libs-3.54.1-r0.apk /tmp/sqlite-libs-3.54.1-r0.apk
RUN echo "af2609a06b57442f410b6e49d8037243d6fd4a5d9810449ba29f7f00383217a9  /tmp/sqlite-libs-3.54.1-r0.apk" | sha256sum -c - \
    && apk --no-network verify /tmp/sqlite-libs-3.54.1-r0.apk \
    && apk --no-network add /tmp/sqlite-libs-3.54.1-r0.apk \
    && rm /tmp/sqlite-libs-3.54.1-r0.apk \
    && addgroup -S -g 65532 fm \
    && adduser -S -D -H -u 65532 -G fm fm

FROM sqlite-base AS builder
USER 0:0
COPY --chown=0:0 wheels/ /opt/build/wheels/
COPY --chown=0:0 backend/requirements-build.txt backend/requirements-runtime.txt /opt/build/
RUN mkdir -p /opt/fm/venv \
    && chown 65532:65532 /opt/fm/venv \
    && find /opt/build/wheels -type d -exec chmod 0555 {} + \
    && find /opt/build/wheels -type f -exec chmod 0444 {} + \
    && chmod 0444 /opt/build/requirements-build.txt /opt/build/requirements-runtime.txt
USER 65532:65532
RUN python -m venv /opt/fm/venv \
    && /opt/fm/venv/bin/python -m pip install \
        --require-hashes --no-index --find-links=/opt/build/wheels --no-deps \
        --only-binary=:all: -r /opt/build/requirements-build.txt \
    && /opt/fm/venv/bin/python -m pip install \
        --require-hashes --no-index --find-links=/opt/build/wheels --no-deps \
        --only-binary=:all: --no-binary=http-ece --no-build-isolation \
        -r /opt/build/requirements-runtime.txt \
    && /opt/fm/venv/bin/python -m pip check

FROM sqlite-base AS candidate
USER 0:0
COPY --from=builder --chown=0:0 /opt/fm/venv /opt/fm/venv
COPY --chown=0:0 backend/app /opt/fm/backend/app
COPY --chown=0:0 backend/alembic /opt/fm/backend/alembic
COPY --chown=0:0 backend/alembic.ini /opt/fm/backend/alembic.ini
COPY --chown=0:0 backend/scripts/family_tree_ops.py /opt/fm/backend/scripts/family_tree_ops.py
COPY --chown=0:0 packages/family-api /opt/fm/packages/family-api
COPY --chown=0:0 ops/sqlite/check_staging_runtime.py /opt/fm/ops/sqlite/check_staging_runtime.py
COPY --chown=0:0 ops/sqlite/staging/rehearse.py /opt/fm/ops/sqlite/staging/rehearse.py
RUN chown -R 0:0 /opt/fm \
    && chmod -R go-w /opt/fm
USER 65532:65532
CMD ["/opt/fm/venv/bin/python", "-I", "-B", "/opt/fm/ops/sqlite/staging/rehearse.py"]
