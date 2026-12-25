/**
 * Hono Type Definitions
 *
 * Centralized type definitions for Hono context variables
 */

import type { auth } from "../lib/auth";
import type { AgentAuthContext } from "../services/agent-auth";

// Hono's own augmentations first: see hono-own-variables.ts.
import type {} from "./hono-own-variables";

/**
 * Variables available in Hono context
 */
export type AppVariables = {
  user: typeof auth.$Infer.Session.user | null;
  session: typeof auth.$Infer.Session.session | null;
  requestId: string;
  /** W3C trace context — populated by requestContextMiddleware */
  traceId?: string;
  spanId?: string;
  agent?: AgentAuthContext;
  /** Enriched ACL context — populated by enrichUserContext middleware */
  userRoleIds?: string[];
  userDepartmentId?: string | null;
  /** The client's address, resolved with TRUSTED_PROXY_HOPS (lib/client-ip.ts), on every /api request */
  clientIp?: string;
};

// Extend Hono's ContextVariableMap globally
declare module "hono" {
  interface ContextVariableMap extends AppVariables {}
}
