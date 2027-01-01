const fs = require('node:fs');
const path = require('node:path');

function serveSftp(sftp, root, { OPEN_MODE, STATUS_CODE }, { disconnect, onStall, aliases }) {
  const handles = new Map();
  let nextHandle = 0;
  const resolve = (file) => path.join(root, path.posix.resolve('/', aliases?.get(file) ?? file).slice(1));
  const attrs = (stat) => ({ mode: stat.mode, size: stat.size, mtime: Math.floor(stat.mtimeMs / 1000) });
  const idFor = (handle) => handle.readUInt32BE();
  const handleFor = (handle) => handles.get(idFor(handle));
  const withRequest = (method, handler) => sftp.on(method, (id, ...args) => {
    try {
      handler(id, ...args);
    } catch (error) {
      const status = error.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE
        : error.code === 'EACCES' ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE;
      sftp.status(id, status, error.message);
    }
  });
  const newHandle = (id, resource) => {
    const handle = Buffer.alloc(4);
    handle.writeUInt32BE(++nextHandle);
    handles.set(nextHandle, resource);
    sftp.handle(id, handle);
  };

  withRequest('REALPATH', (id,file) => sftp.name(id,[{filename:path.posix.resolve('/',file),longname:'',attrs:{}}]));
  withRequest('FSETSTAT', (id, handle, attributes) => {
    fs.fchmodSync(handleFor(handle).fd, attributes.mode);
    sftp.status(id, STATUS_CODE.OK);
  });
  withRequest('STAT', (id, file) => sftp.attrs(id, attrs(fs.statSync(resolve(file)))));
  withRequest('LSTAT', (id, file) => sftp.attrs(id, attrs(fs.lstatSync(resolve(file)))));
  withRequest('FSTAT', (id, handle) => sftp.attrs(id, attrs(fs.fstatSync(handleFor(handle).fd))));
  withRequest('OPEN', (id, file, flags) => {
    if (file.endsWith('/disconnect.txt')) { disconnect(); return; }
    if (file.endsWith('/stall.txt')) { onStall(); return; }
    const modes = fs.constants;
    let mode = (flags & OPEN_MODE.WRITE) ? ((flags & OPEN_MODE.READ) ? modes.O_RDWR : modes.O_WRONLY) : modes.O_RDONLY;
    for (const [sftpFlag, fsFlag] of [['CREAT', 'O_CREAT'], ['TRUNC', 'O_TRUNC'], ['APPEND', 'O_APPEND'], ['EXCL', 'O_EXCL']]) {
      if (flags & OPEN_MODE[sftpFlag]) mode |= modes[fsFlag];
    }
    newHandle(id, { fd: fs.openSync(resolve(file), mode) });
  });
  withRequest('READ', (id, handle, offset, length) => {
    const buffer = Buffer.alloc(length);
    const count = fs.readSync(handleFor(handle).fd, buffer, 0, length, offset);
    if (count === 0) sftp.status(id, STATUS_CODE.EOF);
    else sftp.data(id, buffer.subarray(0, count));
  });
  withRequest('WRITE', (id, handle, offset, data) => {
    fs.writeSync(handleFor(handle).fd, data, 0, data.length, offset);
    sftp.status(id, STATUS_CODE.OK);
  });
  withRequest('CLOSE', (id, handle) => {
    const resource = handleFor(handle);
    if (resource?.fd !== undefined) fs.closeSync(resource.fd);
    handles.delete(idFor(handle));
    sftp.status(id, STATUS_CODE.OK);
  });
  withRequest('OPENDIR', (id, folder) => {
    const local = resolve(folder);
    const entries = fs.readdirSync(local).map((filename) => {
      const stat = fs.lstatSync(path.join(local, filename));
      return { filename, longname: (stat.isDirectory() ? 'd ' : '- ') + filename, attrs: attrs(stat) };
    });
    newHandle(id, { entries });
  });
  withRequest('READDIR', (id, handle) => {
    const resource = handleFor(handle);
    const entries = resource.entries.splice(0);
    if (entries.length) sftp.name(id, entries);
    else sftp.status(id, STATUS_CODE.EOF);
  });
  withRequest('MKDIR', (id, folder) => {
    fs.mkdirSync(resolve(folder));
    sftp.status(id, STATUS_CODE.OK);
  });
  withRequest('RENAME', (id, from, to) => {
    fs.renameSync(resolve(from), resolve(to));
    sftp.status(id, STATUS_CODE.OK);
  });
  withRequest('RMDIR',(id,file)=>{
    fs.rmdirSync(resolve(file));
    sftp.status(id, STATUS_CODE.OK);
  });
  withRequest('REMOVE', (id, file) => {
    fs.unlinkSync(resolve(file));
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.once('close', () => {
    for (const { fd } of handles.values()) if (fd !== undefined) fs.closeSync(fd);
  });
}
module.exports = { serveSftp };
