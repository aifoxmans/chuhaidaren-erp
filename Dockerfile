FROM node:22-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm install
COPY web/ ./
RUN npm run build

FROM rust:1-slim-bookworm AS api
WORKDIR /app
COPY Cargo.toml Cargo.lock* ./
COPY src ./src
COPY migrations ./migrations
RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 ffmpeg fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=api /app/target/release/chuhaidaren-erp ./chuhaidaren-erp
COPY --from=web /web/dist ./web/dist
ENV WEB_DIST=/app/web/dist
EXPOSE 8080
CMD ["./chuhaidaren-erp"]
