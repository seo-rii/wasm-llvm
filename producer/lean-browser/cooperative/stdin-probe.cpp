#include <cstdio>
#include <lean/lean.h>

extern "C" lean_obj_res lean_io_prim_handle_get_line(b_lean_obj_arg handle);

// Lean's IO runtime represents an FS.Handle as an external object containing a FILE*.
static void finalize_stdin(void *) {}
static void visit_stdin(void *, b_lean_obj_arg) {}

int main() {
    auto handle = lean_alloc_external(lean_register_external_class(finalize_stdin, visit_stdin), stdin);

    std::puts("ready");
    lean_object * input = lean_io_prim_handle_get_line(handle);
    if (!lean_io_result_is_ok(input)) return 2;
    std::printf("echo=%s", lean_string_cstr(lean_io_result_get_value(input)));
    lean_dec(input);
    lean_object * end = lean_io_prim_handle_get_line(handle);
    if (!lean_io_result_is_ok(end) || *lean_string_cstr(lean_io_result_get_value(end))) return 3;
    std::puts("eof");
    lean_dec(end);
    lean_dec(handle);
    return 0;
}
