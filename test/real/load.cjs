const { MysqlStorage } = require('@gimble/storage-mysql');

const storage = new MysqlStorage({ url: 'mysql://nobody@db.invalid/none' });
if (typeof storage.credentials().claim !== 'function') throw new Error('The storage has no claim function.');
console.log('Loaded with require.');
