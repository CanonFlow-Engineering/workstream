import { createServer, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WorkstreamStore } from "./adapters/workstream-store.js";

const localAddress = "127.0.0.1";

const securityHeaders = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'self'; base-uri 'none'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

const respondJson = (
  response: ServerResponse,
  status: number,
  value: unknown,
): void => {
  response.writeHead(status, {
    ...securityHeaders,
    "content-type": "application/json; charset=utf-8",
  });
  response.end(`${JSON.stringify(value)}\n`);
};

const respondAsset = (
  response: ServerResponse,
  contentType: string,
  body: Uint8Array,
): void => {
  response.writeHead(200, {
    ...securityHeaders,
    "content-type": contentType,
  });
  response.end(body);
};

const withStore = <T>(
  root: string,
  action: (store: WorkstreamStore) => T,
): T => {
  const store = new WorkstreamStore(root);
  try {
    return action(store);
  } finally {
    store.close();
  }
};

export const createLocalServer = (root: string): Server => {
  const localRoot = resolve(root);
  const indexHtml = readFileSync(new URL("./ui/index.html", import.meta.url));
  const appJs = readFileSync(new URL("./ui/app.js", import.meta.url));
  const stylesCss = readFileSync(new URL("./ui/styles.css", import.meta.url));

  return createServer((request, response) => {
    try {
      const port = request.socket.localPort;
      if (typeof port !== "number") {
        respondJson(response, 400, {
          error: "Local socket port is unavailable.",
        });
        return;
      }
      const host = request.headers.host;
      const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (host === undefined || !allowedHosts.includes(host)) {
        respondJson(response, 403, {
          error: "Host header must name the local loopback address.",
        });
        return;
      }
      const origin = request.headers.origin;
      const allowedOrigins = [
        `http://127.0.0.1:${port}`,
        `http://localhost:${port}`,
      ];
      if (origin !== undefined && !allowedOrigins.includes(origin)) {
        respondJson(response, 403, {
          error: "Cross-origin browser requests are refused.",
        });
        return;
      }
      if (request.headers["sec-fetch-site"] === "cross-site") {
        respondJson(response, 403, {
          error: "Cross-site fetch requests are refused.",
        });
        return;
      }
      if (request.method !== "GET") {
        response.setHeader("allow", "GET");
        respondJson(response, 405, {
          error:
            "This browser interface is read only and accepts GET requests only.",
        });
        return;
      }

      const url = new URL(request.url ?? "/", `http://${localAddress}`);
      const pathname = url.pathname;

      if (pathname.startsWith("/api/")) {
        if (pathname === "/api/status") {
          respondJson(
            response,
            200,
            withStore(localRoot, (store) => {
              const verification = store.verify();
              const items = store.workItems();
              return {
                initialized: verification.eventCount > 0,
                ledgerValid: verification.valid,
                projectionsMatch: verification.projectionsMatch,
                eventCount: verification.eventCount,
                evidenceCount: verification.evidenceCount,
                projectCount: store.projects().length,
                workCount: items.length,
                awaitingGateCount: items.filter(
                  (item) => item.status === "awaiting-gate",
                ).length,
                readOnly: true,
                actorLabelsAreAuthentication: false,
                externalActionsAllowed: false,
              };
            }),
          );
          return;
        }
        if (pathname === "/api/projects") {
          respondJson(
            response,
            200,
            withStore(localRoot, (store) => ({ projects: store.projects() })),
          );
          return;
        }
        if (pathname === "/api/work") {
          const projectId = url.searchParams.get("projectId");
          const status = url.searchParams.get("status");
          respondJson(
            response,
            200,
            withStore(localRoot, (store) => ({
              work: store
                .workItems(projectId ?? undefined)
                .filter((item) => status === null || item.status === status),
            })),
          );
          return;
        }
        const workMatch = /^\/api\/work\/([^/]+)$/u.exec(pathname);
        if (workMatch !== null) {
          const segment = workMatch[1];
          if (segment === undefined) {
            respondJson(response, 404, { error: "Work route not found." });
            return;
          }
          const workId = decodeURIComponent(segment);
          const detail = withStore(localRoot, (store) => {
            const work = store.work(workId);
            if (work === null) return null;
            return {
              work,
              evidence: store.workEvidence(workId),
              activity: store.activity(workId),
            };
          });
          if (detail === null) {
            respondJson(response, 404, { error: "Work item not found." });
            return;
          }
          respondJson(response, 200, detail);
          return;
        }
        if (pathname === "/api/audit") {
          const projectId = url.searchParams.get("projectId");
          respondJson(
            response,
            200,
            withStore(localRoot, (store) => ({
              findings: store.audit(projectId),
            })),
          );
          return;
        }
        respondJson(response, 404, { error: "Local API route not found." });
        return;
      }

      if (pathname === "/" || pathname === "/index.html") {
        respondAsset(response, "text/html; charset=utf-8", indexHtml);
        return;
      }
      if (pathname === "/app.js") {
        respondAsset(response, "text/javascript; charset=utf-8", appJs);
        return;
      }
      if (pathname === "/styles.css") {
        respondAsset(response, "text/css; charset=utf-8", stylesCss);
        return;
      }
      respondJson(response, 404, { error: "Local asset not found." });
      return;
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      respondJson(response, 400, {
        error: raw.replaceAll(resolve(root), "<local>"),
      });
    }
  });
};

export const startLocalServer = (
  root: string,
  port: number,
  onListening: (address: string) => void,
): Server => {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("--port must be an integer from 1 to 65535.");
  }
  const server = createLocalServer(root);
  server.listen(port, localAddress, () => {
    onListening(`http://${localAddress}:${port}`);
  });
  return server;
};
