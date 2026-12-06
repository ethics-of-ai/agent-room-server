import Fastify, { type FastifyInstance } from "fastify";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { resolve } from "node:path";
import type { AgentRunnerKind, ServiceConfig } from "./domain/models";
import type { AgentRunner } from "./runner/AgentRunner";
import { ClaudeCodeRunner } from "./runner/claudeCode/ClaudeCodeRunner";
import { DeepSeekHarnessRunner } from "./runner/deepseek/DeepSeekHarnessRunner";
import { CursorSdkRunner } from "./runner/cursor/CursorSdkRunner";
import { CodexAppServerRunner } from "./runner/codex/CodexAppServerRunner";
import { AcpRunner } from "./runner/acp/AcpRunner";
import { readAcpAdapterConfigs } from "./runner/acp/config";
import { RunnerRuntimeReadiness } from "./runner/runtimeReadiness";
import { FileAuditLogStore } from "./state/FileAuditLogStore";
import { DurableAgentSessionStore } from "./state/DurableAgentSessionStore";
import { EventBus } from "./events/EventBus";
import { loggerOptions } from "./logging/logger";
import { registerHealthRoutes } from "./routes/healthRoutes";
import { registerStatusRoutes } from "./routes/statusRoutes";
import { registerConfigRoutes } from "./routes/configRoutes";
import { registerRunnerRoutes } from "./routes/runnerRoutes";
import { registerMcpServerRoutes } from "./routes/mcpServerRoutes";
import { registerWebsocketRoutes } from "./routes/websocketRoutes";
import { registerHarnessRoutes } from "./routes/harnessRoutes";
import { registerAuthRoutes } from "./routes/authRoutes";
import { registerWorkspaceRoutes } from "./routes/workspaceRoutes";
import { registerAgentSessionRoutes } from "./routes/agentSessionRoutes";
import { registerChildThreadRoutes } from "./routes/childThreadRoutes";
import { ChildThreadService } from "./children/ChildThreadService";
import { WorkspaceGitService } from "./workspace/WorkspaceGitService";
import { registerToolAppCallRoutes } from "./routes/toolAppCallRoutes";
import { ToolAppCallService } from "./agent/toolAppCalls";
import { registerCodingAgentRoutes } from "./routes/codingAgentRoutes";
import { registerEditorCatalogRoutes } from "./routes/editorCatalogRoutes";
import { EditorCatalogStore } from "./editor/EditorCatalogStore";
import type { AuditLogStore } from "./state/AuditLogStore";
import { initializeServiceStorage } from "./config/serviceStorage";
import { LocalWorkspaceRegistry } from "./workspace/LocalWorkspaceRegistry";
import { WorkspaceExplorer } from "./workspace/WorkspaceExplorer";
import { WorkspaceHeadWatcher } from "./workspace/git/headWatcher";
import { WorkspaceTreeWatcher } from "./workspace/explorer/treeWatcher";
import { AgentSessionService } from "./agent/AgentSessionService";
import { AgentAttachmentStore } from "./agent/AgentAttachmentStore";
import { AgentTurnContextAssembler } from "./agent/AgentTurnContextAssembler";
import { ArtifactStore } from "./artifact/ArtifactStore";
import { ARTIFACT_PROMPT_INSTRUCTION } from "./artifact/artifactPrompt";
import { RepositorySketchService } from "./sketch/RepositorySketchService";
import { SketchWorkspaceFiles } from "./sketch/SketchWorkspaceFiles";
import { SketchRepositoryJournal } from "./sketch/SketchRepositoryJournal";
import { SketchIndex } from "./sketch/index/SketchIndex";
import { SketchIndexStore } from "./sketch/index/SketchIndexStore";
import { registerRepositorySketchRoutes } from "./routes/repositorySketchRoutes";
import { SpatialSceneService } from "./scene/SpatialSceneService";
import { registerSpatialSceneRoutes } from "./routes/spatialSceneRoutes";
import { DIAGRAM_PROMPT_INSTRUCTION } from "./scene/diagram/prompt";
import { DiagramHumanEditTracker } from "./scene/diagram/humanEdits";
import { DiagramRenderFeedbackTracker } from "./scene/diagram/renderFeedback";
import {
  configuredLanguageServiceDescriptors,
  LanguageServiceRegistry
} from "./editor/languageServices/registry";
import { LanguageServiceHost } from "./editor/languageServices/LanguageServiceHost";
import type { LanguageServiceDescriptor, LanguageServiceSpawner } from "./editor/languageServices/types";
import type { LanguageServiceLimits } from "./editor/languageServices/limits";
import { registerLanguageServiceRoutes } from "./routes/languageServiceRoutes";

export interface BuildServerInput {
  config: ServiceConfig;
  runners?: Partial<Record<AgentRunnerKind, AgentRunner>>;
  /** Test seam for synthetic servers; production uses the built-in registry. */
  languageServices?: {
    descriptors?: readonly LanguageServiceDescriptor[];
    spawner?: LanguageServiceSpawner;
    limits?: LanguageServiceLimits;
  };
}

export interface BuiltServer {
  app: FastifyInstance;
  eventBus: EventBus;
  auditLogStore: AuditLogStore;
  agentSessions: AgentSessionService;
  /** Exposed so a caller (tests, shutdown) can await `flush()`. */
  durableSessions: DurableAgentSessionStore;
  childThreads: ChildThreadService;
}

export async function buildServer(input: BuildServerInput): Promise<BuiltServer> {
  await initializeServiceStorage(input.config);
  const app = Fastify({ logger: loggerOptions });
  const eventBus = new EventBus();
  const auditLogStore = new FileAuditLogStore(input.config);
  await auditLogStore.initialize();
  auditLogStore.attach(eventBus);
  const runners: Partial<Record<AgentRunnerKind, AgentRunner>> = {
    codex: new CodexAppServerRunner(input.config),
    claude_code: new ClaudeCodeRunner(input.config),
    deepseek: new DeepSeekHarnessRunner(input.config),
    cursor: new CursorSdkRunner(input.config),
    // Externally configured (tier-3) ACP adapters, admitted by stage 1 of
    // startup. The definition list is already parsed and validated by then, so
    // this only instantiates what the registry accepted — and when the channel
    // is off, which is the default, the list is empty and nothing is added.
    ...Object.fromEntries(
      readAcpAdapterConfigs().map((adapter) => [adapter.id, new AcpRunner(input.config, adapter)])
    ),
    ...input.runners
  };
  app.addHook("onClose", async () => {
    for (const runner of Object.values(runners)) {
      await runner?.dispose?.();
    }
  });
  // Runtime readiness starts empty and is never populated at startup. Readiness
  // records what capability discovery proved, so
  // N registered runners must not mean N probe children before the first
  // request. It is per process because a restarted backend has spawned nothing.
  const runnerReadiness = new RunnerRuntimeReadiness();
  const localWorkspaceRegistry = new LocalWorkspaceRegistry(input.config);
  const workspaceExplorer = new WorkspaceExplorer(localWorkspaceRegistry);
  // Reports branch changes made outside AgentRoom, such as a `git switch` in a
  // Mac terminal, so clients never show a branch the checkout has left.
  const headWatcher = new WorkspaceHeadWatcher({
    registry: localWorkspaceRegistry,
    eventBus,
    invalidateFileIndex: (workspaceId) => workspaceExplorer.invalidateFileIndex(workspaceId),
    onError: (error) => app.log.warn({ err: error }, "Workspace HEAD watcher work failed")
  });
  await headWatcher.start();
  app.addHook("onClose", async () => {
    await headWatcher.close();
  });
  // Reports file changes made outside AgentRoom's own mutation routes, such as
  // a terminal command or another editor, so client file trees never go stale.
  const treeWatcher = new WorkspaceTreeWatcher({
    registry: localWorkspaceRegistry,
    eventBus,
    invalidateFileIndex: (workspaceId) => workspaceExplorer.invalidateFileIndex(workspaceId),
    onError: (error) => app.log.warn({ err: error }, "Workspace tree watcher work failed")
  });
  await treeWatcher.start();
  app.addHook("onClose", async () => {
    await treeWatcher.close();
  });
  const languageServiceRegistry = new LanguageServiceRegistry(
    input.config,
    input.languageServices?.descriptors ?? configuredLanguageServiceDescriptors()
  );
  const languageServiceHost = input.config.languageServicesEnabled === true
    ? new LanguageServiceHost({
      config: input.config,
      workspaces: localWorkspaceRegistry,
      registry: languageServiceRegistry,
      ...(input.languageServices?.spawner ? { spawner: input.languageServices.spawner } : {}),
      ...(input.languageServices?.limits ? { limits: input.languageServices.limits } : {})
    })
    : undefined;
  const stopLanguageServiceWorkspaceWatch = languageServiceHost
    ? eventBus.subscribe((event) => {
      if (event.type !== "workspace_removed") return;
      const workspaceId = (event.payload as { workspaceId?: unknown }).workspaceId;
      if (typeof workspaceId === "string") void languageServiceHost.closeWorkspace(workspaceId);
    })
    : undefined;
  if (languageServiceHost) {
    app.addHook("onClose", async () => {
      stopLanguageServiceWorkspaceWatch?.();
      await languageServiceHost.close();
    });
  }
  let agentSessions: AgentSessionService;
  const agentAttachments = new AgentAttachmentStore({
    config: input.config,
    sessionLookup: {
      getSession: (sessionId) => agentSessions.getSession(sessionId)
    }
  });
  await agentAttachments.initialize();
  // Artifacts default on; only an explicit `artifactsEnabled: false` disables the
  // in-band sketch channel (store + parser + prompt instruction).
  const artifactsEnabled = input.config.artifactsEnabled !== false;
  const artifactStore = artifactsEnabled ? new ArtifactStore() : undefined;
  // All three parts of the diagram prompt seam are gated together: the
  // standing contract, the per-turn human-edit summary that gives it salience,
  // and the per-turn render feedback that reports composition problems.
  const sceneEngineEnabled = input.config.sceneEngineEnabled !== false;
  const diagramHumanEdits = sceneEngineEnabled
    ? new DiagramHumanEditTracker({ eventBus, explorer: workspaceExplorer })
    : undefined;
  const diagramRenderFeedback = sceneEngineEnabled
    ? new DiagramRenderFeedbackTracker({ eventBus, explorer: workspaceExplorer })
    : undefined;
  if (diagramHumanEdits || diagramRenderFeedback) {
    app.addHook("onClose", async () => {
      diagramHumanEdits?.dispose();
      diagramRenderFeedback?.dispose();
    });
  }
  const contextAssembler = new AgentTurnContextAssembler({
    workspaceExplorer,
    attachments: agentAttachments,
    ...(artifactsEnabled ? { artifactInstruction: ARTIFACT_PROMPT_INSTRUCTION } : {}),
    clarifyingQuestionsEnabled: input.config.clarifyingQuestionsEnabled !== false,
    runnerConfig: input.config,
    ...(sceneEngineEnabled ? { diagramInstruction: DIAGRAM_PROMPT_INSTRUCTION } : {}),
    ...(diagramHumanEdits ? { diagramHumanEdits } : {}),
    ...(diagramRenderFeedback ? { diagramRenderFeedback } : {}),
    planPrompt: { promptForTurn: (session) => agentSessions.turnTools.promptForTurn(session) },
    // Read at turn time, after the child service below exists.
    childReports: { prepareSummaryForTurn: (session) => childThreads.reports.prepareSummaryForTurn(session) }
  });
  // Session records outlive the process. The store is write-through, so the
  // flush at close only drains what a mark left in flight; a crash loses at
  // most one coalesced write. Hydration is awaited before any route registers
  // so the first request sees the restored list, and the audit store above is
  // already attached, so a turn the previous process left running reaches
  // durable audit as the failure it is.
  const durableSessions = new DurableAgentSessionStore(input.config);
  const sketchFiles = new SketchWorkspaceFiles(localWorkspaceRegistry);
  const sketchIndex = new SketchIndex({
    store: new SketchIndexStore(input.config.stateDir),
    files: sketchFiles,
    listPaths: (id) => workspaceExplorer.freshIndexedPaths(id)
  });
  const repositorySketches = new RepositorySketchService({
    files: sketchFiles,
    journal: new SketchRepositoryJournal(input.config.stateDir),
    eventBus,
    invalidate: (id) => workspaceExplorer.invalidateFileIndex(id),
    changed: (change) => { void sketchIndex.recordChange(change).catch(() => sketchIndex.markDirty(change.workspaceId)); }
  });
  agentSessions = new AgentSessionService({
    registry: localWorkspaceRegistry,
    runners,
    defaultRunnerKind: input.config.runnerKind,
    eventBus,
    contextAssembler,
    ...(artifactStore ? { artifacts: artifactStore } : {}),
    attachments: agentAttachments,
    durableSessions,
    runnerConfig: input.config,
    sketches: { service: repositorySketches, index: sketchIndex }
  });
  await agentSessions.initialize();
  const childThreads = new ChildThreadService({
    sessions: agentSessions,
    registry: localWorkspaceRegistry,
    git: new WorkspaceGitService(localWorkspaceRegistry),
    eventBus,
    runners,
    invalidateFileIndex: (workspaceId) => workspaceExplorer.invalidateFileIndex(workspaceId)
  });
  app.addHook("onClose", async () => childThreads.close());
  const stopSketchIndex = sketchIndex.attach(eventBus, (sessionId) => agentSessions.getSession(sessionId)?.workspaceId);
  await registerRepositorySketchRoutes(app, { sketches: repositorySketches, config: input.config, index: sketchIndex });
  app.addHook("onClose", async () => {
    stopSketchIndex();
    await durableSessions.flush();
  });

  app.addHook("preHandler", async (request, reply) => {
    if (!input.config.requireAuth || !isMutatingMethod(request.method)) return;
    const header = request.headers.authorization;
    if (header !== `Bearer ${input.config.authToken}`) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
  });

  const publicDir = resolve(__dirname, "..", "public");
  await app.register(fastifyStatic, { root: publicDir, prefix: "/" });
  await app.register(fastifyMultipart);
  await registerWebsocketRoutes(app, { eventBus, agentSessions });
  await registerHealthRoutes(app, input.config);
  await registerAuthRoutes(app, input.config);
  await registerStatusRoutes(app, { agentSessions, eventBus, auditLogStore });
  await registerConfigRoutes(app, { config: input.config, eventBus });
  await registerRunnerRoutes(app, { config: input.config, readiness: runnerReadiness });
  await registerMcpServerRoutes(app, { config: input.config, runners });
  await registerCodingAgentRoutes(app, {
    runners,
    defaultRunnerKind: input.config.runnerKind,
    readiness: runnerReadiness
  });
  await registerHarnessRoutes(app, input.config, {
    registry: localWorkspaceRegistry,
    eventBus,
    resolveSessionRunnerKind: (sessionId) => agentSessions.getSession(sessionId)?.runnerKind
  });
  await registerWorkspaceRoutes(app, localWorkspaceRegistry, {
    eventBus,
    config: input.config,
    explorer: workspaceExplorer,
    children: childThreads
  });
  await registerAgentSessionRoutes(app, agentSessions, agentAttachments, input.config, childThreads);
  await registerChildThreadRoutes(app, { children: childThreads, config: input.config });
  await registerToolAppCallRoutes(app, new ToolAppCallService({
    getSession: (sessionId) => agentSessions.getSession(sessionId),
    ...(artifactStore ? { artifacts: artifactStore } : {}),
    runners,
    eventBus
  }));
  await registerLanguageServiceRoutes(app, {
    config: input.config,
    registry: languageServiceRegistry,
    ...(languageServiceHost ? { host: languageServiceHost } : {}),
    ...(input.languageServices?.limits ? { limits: input.languageServices.limits } : {})
  });

  // The spatial render engine defaults on. An
  // explicit `sceneEngineEnabled: false` leaves the read route unregistered
  // entirely, like the terminal when disabled. The service is deliberately
  // thin — it composes a scene/diagram base plus its human layer on every read through the
  // explorer's bounded preview path and keeps no watcher, tracker, or event
  // machinery. Scene files stay ordinary workspace
  // files either way.
  if (sceneEngineEnabled) {
    const spatialScenes = new SpatialSceneService({ explorer: workspaceExplorer });
    await registerSpatialSceneRoutes(app, { scenes: spatialScenes, config: input.config });
  }

  // The editor language catalog defaults on. Only an explicit
  // `languageCatalogEnabled: false` skips the routes. The backend loads its
  // bundled `catalog-assets` once at startup; without an accepted catalog the
  // routes 404 and clients fall back to their bundled editor assets.
  if (input.config.languageCatalogEnabled !== false) {
    const bundledCatalogDir = resolve(__dirname, "..", "catalog-assets");
    const editorCatalog = await EditorCatalogStore.create(bundledCatalogDir, app.log);
    if (!editorCatalog.hasManifest()) {
      app.log.warn(
        { bundledCatalogDir, validation: editorCatalog.validation() },
        "language catalog enabled but no catalog assets were accepted; clients will use bundled editor assets"
      );
    } else {
      app.log.info(
        { version: editorCatalog.getManifest()?.version, unresolvedScopeCount: editorCatalog.unresolvedScopes().length },
        "editor language catalog ready"
      );
    }
    await registerEditorCatalogRoutes(app, editorCatalog, input.config);
  }

  // Interactive terminal (PTY). OFF by default and registered only when the
  // operator opts in via `terminalEnabled`, so the channel — a real unsandboxed
  // shell in a registered workspace — is entirely absent otherwise. The module is
  // imported lazily here so node-pty's native binding only loads on opt-in; a
  // missing/mismatched `pty.node` then cannot crash a terminal-disabled backend at
  // boot. See docs/safety/TRUST_AND_SAFETY.md.
  if (input.config.terminalEnabled === true) {
    const { TerminalSessionService } = await import("./terminal/TerminalSessionService");
    const { registerTerminalRoutes } = await import("./routes/terminalRoutes");
    const terminalSessions = new TerminalSessionService(localWorkspaceRegistry, {
      ...(input.config.terminalMaxSessions !== undefined
        ? { maxSessions: input.config.terminalMaxSessions }
        : {}),
      ...(input.config.terminalShell ? { shell: input.config.terminalShell } : {})
    });
    app.addHook("onClose", async () => {
      terminalSessions.disposeAll();
    });
    await registerTerminalRoutes(app, { terminalSessions, eventBus, config: input.config });
    app.log.warn(
      "interactive terminal enabled: clients can run an unsandboxed shell in registered workspaces"
    );
  }

  return { app, eventBus, auditLogStore, agentSessions, durableSessions, childThreads };
}

function isMutatingMethod(method: string): boolean {
  return ["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase());
}
