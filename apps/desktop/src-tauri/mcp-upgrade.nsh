; AI clients may keep the stdio server running after the desktop app exits.
; Windows permits a running image to be renamed, but not overwritten.
!define MCP_EXE "$INSTDIR\easytodo-mcp.exe"

!macro NSIS_HOOK_PREINSTALL
  ; Never promote a stale payload if extraction is skipped.
  Delete "${MCP_EXE}.pending"
  IfFileExists "${MCP_EXE}.pending" 0 +2
    Abort "Cannot clear ${MCP_EXE}.pending"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "${MCP_EXE}.pending" +2 0
    Abort "Missing ${MCP_EXE}.pending"

  ; Retired images still in use can be cleaned up by a later install.
  Delete "${MCP_EXE}.retired-*.tmp"
  StrCpy $0 0
  mcp_retry:
    StrCpy $1 ""
    IfFileExists "${MCP_EXE}" 0 mcp_publish
  mcp_next_name:
    IntOp $0 $0 + 1
    StrCpy $1 "${MCP_EXE}.retired-$0.tmp"
    IfFileExists "$1" mcp_next_name
    ClearErrors
    Rename "${MCP_EXE}" "$1"
    IfErrors mcp_busy

  mcp_publish:
    ClearErrors
    Rename "${MCP_EXE}.pending" "${MCP_EXE}"
    IfErrors 0 mcp_success
    StrCmp $1 "" mcp_busy
    ClearErrors
    Rename "$1" "${MCP_EXE}"
    IfErrors 0 mcp_busy
    Abort "Unable to restore ${MCP_EXE}. Previous version saved at $1"

  mcp_busy:
    StrCmp $PassiveMode 1 mcp_abort
    StrCpy $2 "Cannot replace ${MCP_EXE}. Close the application using it and retry."
    StrCmp $LANGUAGE 2052 0 +2
      StrCpy $2 "无法替换 ${MCP_EXE}。请关闭占用此文件的应用后重试。"
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$2" /SD IDCANCEL IDRETRY mcp_retry
  mcp_abort:
    Abort "Cannot replace ${MCP_EXE}"
  mcp_success:
    StrCmp $1 "" +2
      Delete "$1"
    ClearErrors
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "${MCP_EXE}"
  Delete "${MCP_EXE}.retired-*.tmp"
  RMDir "$INSTDIR"
!macroend
