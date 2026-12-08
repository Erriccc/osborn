import { createClient } from '@supabase/supabase-js'
import { createSupabaseBrowser, getBrowserUser } from './supabase-browser'
import { SIGNED_URL_TTL_SECONDS } from './storage-url'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''

export const supabase = createClient(supabaseUrl, supabaseAnonKey)

// Storage bucket name for file uploads
const BUCKET_NAME = 'osborn-storage'

/** Per-file upload cap; matches the bucket's file_size_limit (migration 024). */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

export interface UploadResult {
  success: boolean
  url?: string
  error?: string
  /** Set when the file is over MAX_UPLOAD_BYTES, so callers need not re-check the size. */
  errorCode?: 'too_large'
  fileName?: string
  fileType?: string
  size?: number
}

/**
 * Upload a file to Supabase Storage
 */
export async function uploadFile(file: File, folder: string = 'uploads'): Promise<UploadResult> {
  if (!supabaseUrl || !supabaseAnonKey) {
    return { success: false, error: 'Supabase not configured' }
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    const mb = Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))
    return { success: false, error: `${file.name} is ${(file.size / (1024 * 1024)).toFixed(1)} MB; the limit is ${mb} MB`, errorCode: 'too_large' }
  }

  try {
    // The bucket is private (migration 030): write as the signed-in user, under their id.
    const session = createSupabaseBrowser()
    const user = await getBrowserUser(session)
    if (!user) return { success: false, error: 'Sign in to attach files' }

    // Generate unique filename
    const timestamp = Date.now()
    const randomId = Math.random().toString(36).substring(2, 8)
    const ext = file.name.split('.').pop() || 'bin'
    const fileName = `${user.id}/${folder}/${timestamp}-${randomId}.${ext}`

    // Upload to Supabase Storage
    const { error } = await session.storage
      .from(BUCKET_NAME)
      .upload(fileName, file, {
        cacheControl: '3600',
        upsert: false,
      })

    if (error) {
      console.error('Supabase upload error:', error)
      return { success: false, error: error.message }
    }

    const { data: signed, error: signError } = await session.storage
      .from(BUCKET_NAME)
      .createSignedUrl(fileName, SIGNED_URL_TTL_SECONDS)
    if (signError || !signed?.signedUrl) {
      return { success: false, error: signError?.message || 'Could not sign the uploaded file' }
    }

    return {
      success: true,
      url: signed.signedUrl,
      fileName: file.name,
      fileType: file.type,
      size: file.size,
    }
  } catch (err) {
    console.error('Upload failed:', err)
    return { success: false, error: (err as Error).message }
  }
}

/**
 * Upload multiple files
 */
export async function uploadFiles(files: File[], folder: string = 'uploads'): Promise<UploadResult[]> {
  return Promise.all(files.map(file => uploadFile(file, folder)))
}

/**
 * Delete a file from Supabase Storage
 */
export async function deleteFile(filePath: string): Promise<boolean> {
  try {
    const { error } = await createSupabaseBrowser().storage
      .from(BUCKET_NAME)
      .remove([filePath])

    if (error) {
      console.error('Delete error:', error)
      return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * Check if Supabase is properly configured
 */
export function isSupabaseConfigured(): boolean {
  return Boolean(supabaseUrl && supabaseAnonKey)
}
