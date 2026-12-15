import { handleUpdateUser } from '../_shared/handlers.ts'
import { realDeps } from '../_shared/wire.ts'

Deno.serve((req) => handleUpdateUser(req, realDeps()))
