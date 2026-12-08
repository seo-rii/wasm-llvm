#include <cstdio>
#include <lean/lean.h>

extern "C" lean_object * lean_io_promise_new();
extern "C" lean_object * lean_io_promise_result_opt(lean_object *);
extern "C" lean_object * lean_io_promise_resolve(lean_object *, lean_object *);

static lean_object * resolve(lean_object * promise, lean_object *) {
    lean_io_promise_resolve(lean_box(41), promise);
    lean_dec(promise);
    return lean_box(0);
}

static lean_object * plus_one(lean_object * maybe) {
    auto n = lean_unbox(lean_ctor_get(maybe, 0));
    lean_dec(maybe);
    return lean_box(n + 1);
}

static lean_object * bind(lean_object * number) {
    return lean_task_pure(number);
}

static lean_object * get(lean_object * t, lean_object *) {
    return lean_task_get_own(t);
}

static lean_object * probe(int, char **) {
    lean_init_task_manager_using(1);
    auto p = lean_io_promise_new();
    auto t = lean_io_promise_result_opt(p);
    auto mapped = lean_task_map_core(lean_alloc_closure((void *)plus_one, 1, 0), t, 0, false, false);
    auto bound = lean_task_bind_core(mapped, lean_alloc_closure((void *)bind, 1, 0), 0, false, false);
    auto reader = lean_alloc_closure((void *)get, 2, 1);
    lean_closure_set(reader, 0, bound);
    // Lean Task.Priority.dedicated (9) must also run on this worker.
    auto nested = lean_task_spawn_core(reader, 9, false);
    auto writer = lean_alloc_closure((void *)resolve, 2, 1);
    lean_closure_set(writer, 0, p);
    auto write = lean_task_spawn_core(writer, 0, true);
    auto list = lean_alloc_ctor(1, 2, 0);
    lean_ctor_set(list, 0, nested);
    lean_ctor_set(list, 1, lean_box(0));
    auto ready = lean_io_wait_any_core(list);
    auto result = lean_unbox(lean_task_get(ready));
    lean_dec(list);
    lean_dec(write);
    lean_finalize_task_manager();
    std::printf("Promise dependency, nested Task.get, waitAny: %u\n", (unsigned)result);
    return lean_box(result == 42 ? 0 : 1);
}

int main(int argc, char ** argv) {
    return lean_unbox(lean_run_main(probe, argc, argv));
}
