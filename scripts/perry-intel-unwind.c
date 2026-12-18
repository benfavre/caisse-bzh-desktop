// Perry 0.5.1665's TLS header is only 8-byte aligned. Intel libunwind uses
// movaps on its private fields and crashes on a valid JS throw/catch.
// Remove this file when the SDK includes PerryTS/perry@0438d2d8b5.
// Perry keeps the payload separately in TLS and its cleanup is a no-op.
// Adapt only its misaligned header. Pass foreign exceptions through unchanged.
#include <dlfcn.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <unwind.h>

typedef _Unwind_Reason_Code (*raise_fn)(void *);

// Use a byte pointer here since _Unwind_Exception itself requires alignment.
__attribute__((visibility("hidden")))
_Unwind_Reason_Code perry_raise(void *header) __asm__("__Unwind_RaiseException");

_Unwind_Reason_Code perry_raise(void *header) {
  raise_fn next = (raise_fn)dlsym(RTLD_NEXT, "_Unwind_RaiseException");
  if (!next) abort();
  if ((uintptr_t)header % 16 != 0) {
    uint64_t kind;
    memcpy(&kind, header, sizeof(kind));
    if (kind == UINT64_C(0x50455252594a5300)) { // PERRYJS\0
      static _Thread_local _Alignas(16) struct _Unwind_Exception aligned;
      memcpy(&aligned, header, sizeof(aligned));
      return next(&aligned);
    }
  }
  return next(header);
}
