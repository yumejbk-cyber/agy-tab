"""用当前 Windows 账户的 DPAPI 保护建议。明文只通过进程管道传递。"""
import ctypes as c
from ctypes import wintypes as w
import sys


class Blob(c.Structure):
    _fields_ = [("size", w.DWORD), ("data", c.c_void_p)]


def transform(payload, operation):
    if not payload or operation not in ("seal", "open"):
        raise ValueError("缓存操作或输入无效")
    lib = c.WinDLL("crypt32", use_last_error=True)
    kernel = c.WinDLL("kernel32")
    fn = lib.CryptProtectData if operation == "seal" else lib.CryptUnprotectData
    fn.argtypes = [c.POINTER(Blob), c.c_void_p, c.c_void_p, c.c_void_p, c.c_void_p, w.DWORD, c.POINTER(Blob)]
    fn.restype = w.BOOL
    kernel.LocalFree.argtypes = [c.c_void_p]
    kernel.LocalFree.restype = c.c_void_p
    buf = c.create_string_buffer(payload)
    source, result = Blob(len(payload), c.addressof(buf)), Blob()
    # CRYPTPROTECT_UI_FORBIDDEN。只用当前用户，不启用整机共享。
    if not fn(c.byref(source), None, None, None, None, 1, c.byref(result)):
        raise c.WinError(c.get_last_error())
    try:
        return c.string_at(result.data, result.size)
    finally:
        kernel.LocalFree(result.data)


if __name__ == "__main__":
    sys.stdout.buffer.write(transform(sys.stdin.buffer.read(), sys.argv[1]))
