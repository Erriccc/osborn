// One list of the media the chat can show inline. attachmentKind decides an attachment's kind,
// TextInput builds the picker's video extensions and MessageBubble decides how a link renders
// with it, so they cannot drift apart.
const VIDEO_EXT_LIST = ['mp4', 'mov', 'webm', 'm4v']
export const IMAGE_EXTS = /\.(png|jpg|jpeg|gif|webp|svg|bmp)(\?|$)/i
export const VIDEO_EXTS = new RegExp(`\\.(${VIDEO_EXT_LIST.join('|')})(\\?|$)`, 'i')
export const VIDEO_ACCEPT = VIDEO_EXT_LIST.map((e) => `.${e}`).join(',')

// Browsers type a .ts file as video (video/mp2t, video/vnd.dlna.mpeg-tts); here it is TypeScript.
export const isVideoFile = (f: File) => f.type.startsWith('video/') && !/\.tsx?$/i.test(f.name)

// Only what the chat can play counts as video (mkv/avi/3gp do not play inline); anything else is a file card.
export type AttachmentKind = 'image' | 'video' | 'file'
export const attachmentKind = (f: File): AttachmentKind =>
  f.type.startsWith('image/') ? 'image' : isVideoFile(f) && VIDEO_EXTS.test(f.name) ? 'video' : 'file'
