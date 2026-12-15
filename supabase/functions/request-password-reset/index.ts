import { handleResetRequest } from '../_shared/handlers.ts'
import { realDeps } from '../_shared/wire.ts'

Deno.serve((req) => handleResetRequest(req, realDeps()))
