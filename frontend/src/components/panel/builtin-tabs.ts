// Side-effect imports: each module calls registerTab() once at load.
// To add a panel tab (Activity timeline, Preview, Browser, Diagram), create its
// module under panel/ and add one import line here. VoiceRoom.tsx and
// RightPanel.tsx stay unchanged.
import './OutputsTab'
import './LiveTab'
