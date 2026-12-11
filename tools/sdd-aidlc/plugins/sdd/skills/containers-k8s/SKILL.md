---
name: containers-k8s
description: Container and Kubernetes delivery guide for the sdd workflow — production Dockerfiles per stack (multi-stage, pinned base, non-root, small, reproducible, cache-friendly), .dockerignore, health endpoints, docker compose for local dev and tests, Kubernetes Deployments (probes, resources, security context, graceful shutdown, PDB, HPA), Helm chart structure and values discipline, config and secrets, image scanning, and how to verify all of it in CI. Use when a plan adds or changes a Dockerfile, compose file, Helm chart or Kubernetes manifest.
---

# Containers and Kubernetes

Find what exists (`Dockerfile`, `compose*.yml`, `charts/<app>`, `k8s/`, kustomize overlays) and extend it.
Do not introduce a new packaging tool (Helm vs kustomize) inside a feature item. Project conventions win
(see `dev-stacks`).

## Dockerfile rules
1. **Multi-stage**: build tools in the build stage only; runtime stage has the app + runtime.
2. **Pinned base**: exact version tag (`eclipse-temurin:21.0.5_11-jre-alpine`), digest-pinned for production
   (`@sha256:...`) where the project does it. Never `latest`.
3. **Non-root**: `USER 10001` (numeric, so `runAsNonRoot` can verify); files owned by root, not writable.
4. **Cache order**: copy dependency manifests and install before copying source.
5. **No secrets** in `ARG`/`ENV`/layers — use BuildKit `--mount=type=secret` for private registries.
6. **Exec-form** `ENTRYPOINT ["..."]` so the process is PID 1 and receives SIGTERM (or use `tini`).
7. `.dockerignore`: `.git`, `node_modules`, `target`, `build`, `.venv`, `.env*`, test reports, local data.
8. `HEALTHCHECK` only for plain docker/compose use; Kubernetes uses probes.

### Java (Spring Boot)
```dockerfile
FROM eclipse-temurin:21-jdk-alpine AS build
WORKDIR /src
COPY mvnw pom.xml ./
COPY .mvn .mvn
RUN ./mvnw -q -B dependency:go-offline
COPY src src
RUN ./mvnw -q -B package -DskipTests && java -Djarmode=tools -jar target/*.jar extract --layers --destination /out

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=build /out/dependencies/ ./
COPY --from=build /out/spring-boot-loader/ ./
COPY --from=build /out/snapshot-dependencies/ ./
COPY --from=build /out/application/ ./
USER 10001
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75 -XX:+ExitOnOutOfMemoryError"
ENTRYPOINT ["java", "-jar", "app.jar"]
```
(Layer-extract syntax differs before Boot 3.3 — `-Djarmode=layertools ... extract`.) Tests run in CI, not
in the image build.

### Node
```dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
ENTRYPOINT ["node", "dist/server.js"]
```
Never `npm start` as entrypoint (npm swallows SIGTERM). Frontend SPA: build stage + `nginx-unprivileged`
(or the project's static server) serving `dist/`, with SPA fallback and security headers.

### Python
```dockerfile
FROM python:3.12-slim AS build
WORKDIR /app
COPY --from=ghcr.io/astral-sh/uv:0.5 /uv /bin/uv
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY app app
RUN uv sync --frozen --no-dev

FROM python:3.12-slim
WORKDIR /app
COPY --from=build /app /app
ENV PATH="/app/.venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 10001
ENTRYPOINT ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
```
(Pin the `uv` image tag the project uses; with pip use `pip install --no-cache-dir -r requirements.txt` from a lock.)

## Health endpoints (app side)
- **liveness**: process is alive and not deadlocked — no dependency checks (a DB outage must not restart every pod).
- **readiness**: can serve traffic — includes critical dependencies; returns not-ready during shutdown.
- **startup**: slow boot (JVM, migrations) — protects liveness during start.
Spring: `/actuator/health/liveness|readiness` (`management.endpoint.health.probes.enabled=true`).

## Graceful shutdown
On SIGTERM: readiness → failing, stop accepting, finish in-flight requests, close pools, exit before
`terminationGracePeriodSeconds`. Spring: `server.shutdown=graceful`. Node/Python: handle SIGTERM in the
server. Add a short `preStop` sleep (5–10s) so endpoints are removed before the app stops listening.

## Kubernetes Deployment essentials
```yaml
spec:
  replicas: {{ .Values.replicaCount }}
  strategy: { type: RollingUpdate, rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } }
  template:
    spec:
      automountServiceAccountToken: false
      securityContext: { runAsNonRoot: true, seccompProfile: { type: RuntimeDefault } }
      terminationGracePeriodSeconds: 40
      containers:
        - name: app
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          ports: [{ name: http, containerPort: 8080 }]
          envFrom:
            - configMapRef: { name: {{ include "app.fullname" . }} }
            - secretRef: { name: {{ .Values.existingSecret }} }
          resources:
            requests: { cpu: 250m, memory: 512Mi }
            limits: { memory: 512Mi }               # memory limit = request; CPU limit usually omitted
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: ["ALL"] }
          startupProbe:   { httpGet: { path: /health/startup, port: http }, periodSeconds: 5, failureThreshold: 30 }
          livenessProbe:  { httpGet: { path: /health/live, port: http }, periodSeconds: 10 }
          readinessProbe: { httpGet: { path: /health/ready, port: http }, periodSeconds: 5 }
          lifecycle: { preStop: { exec: { command: ["sleep", "5"] } } }
          volumeMounts: [{ name: tmp, mountPath: /tmp }]
      volumes: [{ name: tmp, emptyDir: {} }]
```
Plus: `PodDisruptionBudget` (minAvailable 1 or maxUnavailable 1) when replicas > 1; HPA on CPU/custom
metric with sane min/max; topology spread or anti-affinity across zones/nodes; NetworkPolicy (deny by
default, allow what the app calls); dedicated ServiceAccount with least RBAC.

## Helm discipline
- `values.yaml` documents every value with a comment and safe defaults; environment files
  (`values-dev.yaml`, `values-prod.yaml`) only override.
- No secrets in values files — reference an existing Secret / external-secrets / sealed-secrets.
- `values.schema.json` for required and typed values; `helm lint --strict` passes.
- Templates use helpers for names/labels (`app.kubernetes.io/name`, `instance`, `version`, `component`).
- `checksum/config` annotation on the pod template so config changes roll pods.
- Image tag set per release (CI), never `latest`; `imagePullPolicy: IfNotPresent`.
- Migrations: a pre-upgrade Job (hook) or app-start migration with a lock — one strategy, documented.

## Compose for local dev and tests
Pin service images, named volumes, healthchecks + `depends_on: condition: service_healthy`, ports bound
to `127.0.0.1`, env from a gitignored `.env` with a committed `.env.example` (key names only).

## Verify (CI or before `gate build` when these files are in scope)
- `docker build` succeeds; `docker run` → health endpoint OK; container runs as non-root (`id`).
- Image scan (Trivy/Grype/Docker Scout): no fixable critical/high CVEs introduced.
- `hadolint Dockerfile`; `helm lint --strict` + `helm template ... | kubeconform -strict`;
  policy checks (kube-linter/Polaris/Checkov) if the project has them.
- AC tests for deployment behaviour (e.g. graceful shutdown, readiness during dependency outage) are
  integration tests against the built image (Testcontainers `GenericContainer` from the Dockerfile), tagged
  `ITEM.AC-n`.

## Anti-patterns (review findings)
| Don't | Why | Do |
|---|---|---|
| `FROM x:latest` | non-reproducible builds | pinned tag/digest |
| Running as root | container escape blast radius | numeric non-root user |
| Secrets in Dockerfile/values/ConfigMap | leaked via image/registry/git | Secret refs, BuildKit secrets |
| Liveness checks the DB | cascading restarts on outage | liveness = process only |
| No resources requests/limits | noisy neighbours, OOM kills | requests + memory limit |
| `npm start` / shell-form entrypoint | SIGTERM lost, hard kills | exec form, direct binary |
| Copying the whole repo before installing deps | cache busted every build | manifests first |
| Tests or dev deps in runtime image | size + attack surface | multi-stage, prune |
