import { getSupabase } from '../lib/supabase'
import { readPublicEnv } from '../lib/env'

export const IMAGE_BUCKET = 'product-images'

/**
 * Uploads one file to the private bucket with real progress (supabase-js has no progress callback, so this talks
 * to the Storage endpoint directly with the signed-in user's own session token; no secret key is involved).
 * Never overwrites: a name that already exists is an error.
 */
export async function uploadWithProgress(path: string, file: File, contentType: string, onProgress: (fraction: number) => void): Promise<void> {
  const db = getSupabase()
  const { data } = await db.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Your session has ended. Sign in again, then retry the upload.')
  const env = readPublicEnv()
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${env.supabaseUrl}/storage/v1/object/${IMAGE_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('apikey', env.supabaseAnonKey)
    xhr.setRequestHeader('x-upsert', 'false')
    xhr.setRequestHeader('Content-Type', contentType)
    xhr.setRequestHeader('Cache-Control', 'max-age=31536000')
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve()
      : reject(new Error(xhr.status === 413 ? 'That file is too large for the server (limit 5 MB).' : xhr.status === 401 || xhr.status === 403 ? 'You are not allowed to upload images.' : 'The upload failed. Check your connection and try again.')))
    xhr.onerror = () => reject(new Error('The upload failed. Check your connection and try again.'))
    xhr.onabort = () => reject(new Error('The upload was cancelled.'))
    xhr.send(file)
  })
}
