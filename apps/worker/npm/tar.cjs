"use strict";
// npm bundles tar 7, which the image scan refuses and which has no fixed 7.x.
// replace-tar.ts puts tar 8 in its place with this file as the entry: the
// stream calls npm makes of tar 7, answered by tar 8's promises.
const { PassThrough, Readable, Writable } = require("node:stream");
const tar = require("./dist/commonjs/index.min.js");

const quiet = () => {};

exports.x = exports.extract = (options, files) => {
  if (options.file !== undefined) return tar.extract(options, files);
  const input = new PassThrough();
  const done = tar.extract({ onwarn: quiet, ...options, input }, files);
  const sink = new Writable({
    // tar stops reading at the archive's end; what follows is dropped.
    write(chunk, _encoding, next) {
      if (input.destroyed || input.write(chunk)) return next();
      const go = () => {
        input.off("drain", go).off("close", go);
        next();
      };
      input.on("drain", go).on("close", go);
    },
    final(next) {
      input.end();
      done.then(() => next(), next);
    },
    // A download cut short ends the extraction with it.
    destroy(error, next) {
      input.destroy();
      next(error);
    },
  });
  done.catch((error) => sink.destroy(error));
  return sink.once("finish", () => sink.emit("end"));
};

exports.c = exports.create = (options, files) => {
  const stream = Readable.fromWeb(tar.create(options, files));
  stream.concat = async () => Buffer.concat(await stream.toArray());
  return stream;
};

exports.t = exports.list = ({ filter, onentry, onReadEntry, ...options }) => ({
  on() {
    return this;
  },
  end(input) {
    tar.listSync({
      onwarn: quiet,
      ...options,
      input,
      onEntry(entry) {
        entry.concat = () => Promise.resolve(Buffer.from(entry.bytes()));
        if (filter?.(entry.path, entry) === false) return;
        (onReadEntry ?? onentry)?.(entry);
      },
    });
    return this;
  },
});
