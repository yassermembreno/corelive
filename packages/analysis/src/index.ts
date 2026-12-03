export {
  runAnalysis,
  type RunAnalysisDependencies,
  type RunAnalysisResult,
} from './run-analysis.js';
export {
  AnalysisRequestSchema,
  type AnalysisRequest,
} from './contracts/analysis-request.js';
export {
  AnalysisReportSchema,
  InferredBlockSchema,
  RelationClaimSchema,
  type AnalysisReport,
  type DerivedBlock,
  type EvidenceRecord,
  type Hypothesis,
  type InferredBlock,
  type ObservedBlock,
  type RelationClaim,
} from './contracts/analysis-report.js';
export {
  TestEvidenceSchema,
  type TestEvidence,
} from './contracts/test-evidence.js';
export {
  AnalysisLimitsSchema,
  limitsFromEnv,
  resolveLimits,
  type AnalysisLimits,
} from './contracts/limits.js';
export {
  DEFAULT_ANALYSIS_EDGE_TYPES,
  describeEdgeSemantics,
  edgeRole,
} from './edge-semantics.js';
export {
  AnalysisOrchestrator,
  type AnalysisDependencies,
  type AnalysisFailure,
  type AnalysisSuccess,
  type ReasoningMode,
} from './orchestrator/analysis-orchestrator.js';
export {
  createReasoningContext,
  ReasoningSupervisor,
  SpecialistRegistry,
  DependencySpecialist,
  CodeSpecialist,
  ImpactSpecialist,
  EvidenceReviewer,
  DeterministicPlanningStrategy,
  DeterministicSemanticReviewer,
  isTrivialHypothesisText,
  isExcerptEcho,
  adaptContextToInferred,
  ContributionMerger,
  publishableEntries,
  type ReasoningAuditSummary,
  type Specialist,
  type PlanningStrategy,
  type AnalysisSeed,
  type SemanticHypothesisReviewer,
} from './reasoning/index.js';
export { ComponentQueryTool } from './tools/component-query-tool.js';
export { DependencyTool } from './tools/dependency-tool.js';
export {
  queryIncomingByRole,
  type IncomingParticipation,
} from './tools/incoming-participation.js';
export {
  EvidenceTool,
  classifyEvidence,
} from './tools/evidence-tool.js';
export {
  SourceEvidenceTool,
  isPathInsideRoot,
  hashSourceContent,
  resolveSafeRepoPath,
  type SourceEvidenceResult,
  type SourceEvidenceRequest,
  type SourceEvidenceStatus,
} from './tools/source-evidence-tool.js';
export {
  resolveSymbolBody,
  isJsOrTsPath,
  type ResolveSymbolBodyInput,
  type SymbolBodyMatch,
} from './tools/symbol-body-resolver.js';
export {
  extractSemanticFacts,
  type SemanticFacts,
  type ParameterFact,
  type BranchFact,
  type ReturnFact,
  type CallFact,
  type TransformationFact,
} from './tools/semantic-facts-extractor.js';
export {
  presentReport,
  type PresentReportOptions,
  type SourceEvidencePresentation,
} from './present/report-presenter.js';
export {
  presentWhoCalls,
  presentDependencies,
  presentDependents,
  presentPath,
  presentEvidence,
} from './present/query-presenter.js';
export {
  describeRelation,
  edgeTypeNoun,
  translateNodeType,
  absenceCaveat,
  pathNotFailureCaveat,
} from './present/relation-phrases.js';
export {
  formatLocation,
  groupReaches,
  dedupeEvidenceLines,
} from './present/format.js';
export {
  buildUnderstandingContext,
  formatUnderstandingEvidence,
  type UnderstandingContext,
} from './context/understanding-context.js';
export {
  ExplanationSpecialist,
  PROMPT_VERSION,
} from './specialist/explanation-specialist.js';
export { OllamaAdapter } from './specialist/ollama-adapter.js';
export type { LanguageModel } from './specialist/language-model.js';
export {
  LanguageModelError,
  LanguageModelTimeoutError,
} from './specialist/language-model.js';
export {
  validateInferred,
  validateClaimsAgainstGraph,
  sanitizeInferredRaw,
  parseModelJson,
  relationsFromObserved,
  buildEvidenceToEdgesIndex,
  claimEvidenceSupportsEdge,
  checkClaimFidelity,
  checkSemanticFidelity,
  computeEvidenceCoverage,
  type AuthorizedRelation,
} from './specialist/output-validator.js';
export { applyClaimDerivedNarrative } from './specialist/claim-narrative.js';
export {
  consoleAnalysisLogger,
  silentAnalysisLogger,
  type AnalysisLogger,
  type AnalysisLogEvent,
} from './logging.js';
