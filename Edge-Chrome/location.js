// Directory handles are structured-cloneable in IndexedDB, not in JSON storage.
function openDB(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('shiying-settings',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('locations');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>resolve(req.result);
  });
}
export async function folderStore(value){
  const db=await openDB();
  try{
    return await new Promise((resolve,reject)=>{
      const tx=db.transaction('locations',value===undefined?'readonly':'readwrite');
      const store=tx.objectStore('locations');
      const req=value===undefined?store.get('output'):value===null?store.delete('output'):store.put(value,'output');
      tx.oncomplete=()=>resolve(req.result||null);
      tx.onabort=()=>reject(tx.error);
    });
  }finally{db.close()}
}
