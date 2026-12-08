/* Emscripten 6.0 JS library, linked into the private-memory frontend. */
addToLibrary({
  fd_read__deps: ['$SYSCALLS', '$doReadv', '$FS'],
  fd_read: function (fd, iov, iovcnt, pnum) {
    try {
      var stream = SYSCALLS.getStreamFromFD(fd);
      // Keep the runtime's handling of files, including a file reopened on descriptor zero.
      var terminal = Module['readStdin'] && FS.isChrdev(stream.node.mode) &&
        stream.node === FS.lookupPath('/dev/stdin', {follow: true}).node;
      if (!terminal) {
        HEAPU32[pnum >>> 2] = doReadv(stream, iov, iovcnt);
        return 0;
      }
      var capacity = 0;
      for (var i = 0; i < iovcnt; i++) capacity += HEAPU32[((iov + 8 * i) >>> 2) + 1];
      if (!capacity) {
        HEAPU32[pnum >>> 2] = 0;
        return 0;
      }
      return Promise.resolve(Module['readStdin'](capacity)).then((bytes) => {
        if (!(bytes instanceof Uint8Array) || bytes.length > capacity)
          throw new TypeError('Lean stdin must return a byte chunk within the requested length.');
        // Reacquire the heap views after suspension to allow Wasm memory growth.
        var offset = 0;
        for (var i = 0; i < iovcnt && offset < bytes.length; i++) {
          var base = (iov + 8 * i) >>> 2;
          var count = Math.min(HEAPU32[base + 1], bytes.length - offset);
          HEAPU8.set(bytes.subarray(offset, offset + count), HEAPU32[base]);
          offset += count;
        }
        HEAPU32[pnum >>> 2] = offset;
        return 0;
      });
    } catch (error) {
      if (error instanceof FS.ErrnoError) return error.errno;
      throw error;
    }
  }
});
