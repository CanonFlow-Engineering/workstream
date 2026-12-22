const byId = (id) => document.getElementById(id);

const clearNode = (node) => {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
};

const makeElement = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const setNotice = (message) => {
  const notice = byId("notice");
  if (notice) notice.textContent = message;
};

const getJson = async (path) => {
  const response = await fetch(path, {
    method: "GET",
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(
      body && body.error ? body.error : `Request failed: ${response.status}`,
    );
  }
  return body;
};

const setText = (id, text) => {
  const node = byId(id);
  if (node) node.textContent = text;
};

const renderStatus = async () => {
  const status = await getJson("/api/status");
  setText(
    "status-valid",
    status.ledgerValid ? "Pass (valid)" : "Fail (invalid)",
  );
  setText("status-projections", status.projectionsMatch ? "Match" : "Mismatch");
  setText("status-events", String(status.eventCount));
  setText("status-evidence", String(status.evidenceCount));
  setText("status-work", String(status.workCount));
  setText("status-gates", String(status.awaitingGateCount));
};

const renderProjectOptions = (projects) => {
  const select = byId("project-filter");
  if (!select) return;
  const current = select.value;
  clearNode(select);
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "All projects";
  select.append(allOption);
  for (const project of projects) {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = `${project.name} (${project.id})`;
    select.append(option);
  }
  if (projects.some((project) => project.id === current))
    select.value = current;
};

const appendField = (container, label, value) => {
  const text =
    value === null || value === undefined || value === ""
      ? "None"
      : String(value);
  container.append(makeElement("p", "hash-text", `${label}: ${text}`));
};

const selectWork = async (workId) => {
  const detail = byId("work-detail");
  if (!detail) return;
  try {
    const data = await getJson(`/api/work/${encodeURIComponent(workId)}`);
    clearNode(detail);
    const work = data.work;
    const heading = makeElement("h3", "", work.title);
    heading.id = "work-detail-heading";
    heading.tabIndex = -1;
    detail.append(heading);
    appendField(detail, "Work ID", work.id);
    appendField(detail, "Status", work.status);
    appendField(detail, "Repository", work.candidate.repository);
    appendField(detail, "Commit", work.candidate.commit);
    appendField(detail, "Artifact SHA-256", work.candidate.artifactSha256);
    appendField(detail, "Claimant label", work.claimant);
    appendField(detail, "Mandate hash", work.mandateEvidenceHash);
    appendField(
      detail,
      "Latest test verdict",
      work.testObservation
        ? `${work.testObservation.verdict} (${work.testObservation.actor.kind}:${work.testObservation.actor.id})`
        : "None",
    );
    appendField(
      detail,
      "Latest Judge verdict",
      work.judgeObservation
        ? `${work.judgeObservation.verdict} (${work.judgeObservation.actor.kind}:${work.judgeObservation.actor.id})`
        : "None",
    );
    appendField(
      detail,
      "Human gate decision",
      work.gateDecision
        ? `${work.gateDecision.decision} by label ${work.gateDecision.actor.id}`
        : "Not decided",
    );
    const evidenceHeading = makeElement("h4", "", "Linked evidence hashes");
    detail.append(evidenceHeading);
    for (const item of data.evidence) {
      appendField(detail, "Evidence", `${item.sha256} (${item.bytes} bytes)`);
    }
    const activityHeading = makeElement("h4", "", "Ledger activity");
    detail.append(activityHeading);
    for (const event of data.activity) {
      const actorText = `${event.actor.kind}:${event.actor.id}`;
      detail.append(
        makeElement(
          "p",
          "",
          `#${event.sequence} ${event.type} · ${actorText} · ${event.timestamp}`,
        ),
      );
    }
    heading.focus();
  } catch (error) {
    setNotice(error instanceof Error ? error.message : String(error));
  }
};

const renderWorkList = async () => {
  const projectSelect = byId("project-filter");
  const statusSelect = byId("status-filter");
  const params = new URLSearchParams();
  const projectId = projectSelect ? projectSelect.value : "";
  const status = statusSelect ? statusSelect.value : "";
  if (projectId) params.set("projectId", projectId);
  if (status) params.set("status", status);
  const query = params.toString();
  const data = await getJson(`/api/work${query ? `?${query}` : ""}`);
  if (!projectSelect || projectSelect.options.length <= 1) {
    const projectsData = await getJson("/api/projects");
    renderProjectOptions(projectsData.projects);
  }
  const list = byId("work-list");
  if (!list) return;
  clearNode(list);
  if (data.work.length === 0) {
    list.append(
      makeElement("p", "", "No work items match the current filters."),
    );
    return;
  }
  for (const work of data.work) {
    const card = makeElement("article", "card");
    card.append(makeElement("h3", "", work.title));
    card.append(
      makeElement(
        "p",
        "",
        `Status: ${work.status} · Project: ${work.projectId}`,
      ),
    );
    card.append(
      makeElement(
        "p",
        "hash-text",
        `Candidate commit: ${work.candidate.commit}`,
      ),
    );
    const button = makeElement("button", "", `Inspect ${work.id}`);
    button.type = "button";
    button.addEventListener("click", () => void selectWork(work.id));
    card.append(button);
    list.append(card);
  }
};

const renderWorkViews = async () => {
  try {
    await renderWorkList();
    setNotice("Local ledger data loaded. Browser changes are disabled.");
  } catch (error) {
    setNotice(error instanceof Error ? error.message : String(error));
  }
};

const renderAudit = async () => {
  const list = byId("audit-list");
  if (!list) return;
  try {
    const projectSelect = byId("project-filter");
    const projectId =
      projectSelect && projectSelect.value
        ? `?projectId=${encodeURIComponent(projectSelect.value)}`
        : "";
    const data = await getJson(`/api/audit${projectId}`);
    clearNode(list);
    if (data.findings.length === 0) {
      list.append(
        makeElement(
          "p",
          "",
          "No Decision Audit findings in the observed local scope.",
        ),
      );
      return;
    }
    for (const finding of data.findings) {
      const card = makeElement("article", "card");
      card.append(
        makeElement("h3", "", `${finding.severity} · ${finding.ruleId}`),
      );
      card.append(makeElement("p", "", `Subject: ${finding.subjectId}`));
      card.append(makeElement("p", "", finding.cause));
      card.append(
        makeElement("p", "", `Next local action: ${finding.nextLocalAction}`),
      );
      list.append(card);
    }
  } catch (error) {
    setNotice(error instanceof Error ? error.message : String(error));
  }
};

const init = async () => {
  byId("refresh-work")?.addEventListener("click", () => void renderWorkViews());
  byId("refresh-audit")?.addEventListener("click", () => void renderAudit());
  byId("project-filter")?.addEventListener(
    "change",
    () => void renderWorkViews(),
  );
  byId("status-filter")?.addEventListener(
    "change",
    () => void renderWorkViews(),
  );
  try {
    await renderStatus();
    await renderWorkViews();
  } catch (error) {
    setNotice(error instanceof Error ? error.message : String(error));
  }
};

void init();
