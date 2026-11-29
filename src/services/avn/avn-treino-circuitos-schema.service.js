'use strict';
const fs=require('node:fs');
const path=require('node:path');
const pool=require('../../../db/connection');
let pending=null;

module.exports=function ensureCircuitos(){
 if(!pending){
  const sql=fs.readFileSync(path.join(__dirname,'../../../db/sql/20261129_avn_execucao_circuitos.sql'),'utf8');
  pending=pool.query(sql).catch(error=>{pending=null;throw error;});
 }
 return pending;
};
