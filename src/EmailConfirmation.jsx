import React,{useState} from 'react';
import {emailLink,request} from './api-client';
export default function EmailConfirmation(){
 const [busy,setBusy]=useState(false),[done,setDone]=useState(false),[error,setError]=useState('');
 async function confirm(){setBusy(true);setError('');try{await request('/auth/confirm',{method:'POST',body:{token:emailLink.token}});emailLink.token=null;setDone(true);}catch(e){setError(e.message);}finally{setBusy(false);}}
 return <div className="app-shell auth-shell"><main className="auth-main"><section className="auth-card"><h1>Konfirmasi email SakuPintar</h1><p>{done?'Konfirmasi berhasil. Untuk perubahan email, konfirmasikan tautan di email lama dan baru sebelum masuk kembali.':'Tekan tombol untuk mengonfirmasi permintaanmu.'}</p>{error&&<p className="auth-error" role="alert">{error}</p>}{!done&&<button className="full-button" disabled={busy} onClick={confirm}>{busy?'Memproses…':'Konfirmasi Email'}</button>}<a href="/">Kembali ke Masuk</a></section></main></div>;
}
