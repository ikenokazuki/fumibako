# --aot compiles the server to machine code: no JavaScript source, no package manager and no JIT in the image.
# If a platform has trouble with it: --build-arg COMPILE_FLAGS="--compile --bytecode"
FROM docker.io/oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS build
ARG COMPILE_FLAGS="--compile --aot"
WORKDIR /build
COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY shared/ shared/
COPY src/ src/
COPY web/ web/
COPY docs/ docs/
RUN bun run build:web \
 && bun build ${COMPILE_FLAGS} --outfile=/out/app/fumibako src/main.ts \
 && mv dist/public /out/app/public && mv dist/web-assets.sha256 /out/app/ \
 && mkdir /out/data

# No shell, no package manager, one process without root.
FROM gcr.io/distroless/cc-debian13@sha256:d3060f1f46d2e4b2e11b5dfc1244df4402ec9f3e3cc2ecca5eae6bd1ee76890a
COPY --from=build /out/app /app
# A new named volume takes its owner from here.
COPY --from=build --chown=10001:10001 /out/data /data
COPY LICENSE NOTICE THIRD_PARTY_LICENSES /app/
ENV HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data \
    WEB_DIR=/app/public \
    MASTER_KEY_FILE=/run/secrets/master-key
USER 10001:10001
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/app/fumibako", "health"]
ENTRYPOINT ["/app/fumibako"]
