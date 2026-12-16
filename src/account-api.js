import {request,apiClient,authMessage} from './api-client';
import {avatarStyles,ownedAvatar,validProfileName} from './account-utils';
export function accountMessage(error){return error?.accountMessage?error.message:authMessage(error);}
function fail(message){throw Object.assign(new Error(message),{accountMessage:true});}
export async function avatarUrl(path,userId){return ownedAvatar(path,userId)?'/api/avatar/'+path:'';}
export async function saveProfile({userId,name,style,photo,removePhoto,previousPath}){
 if(!validProfileName(name))fail('Nama harus 1 sampai 60 karakter.');if(!avatarStyles.includes(style))fail('Pilih avatar yang tersedia.');
 let path=removePhoto?null:(previousPath||null),uploaded=null;
 if(photo){const data=await request('/account/avatar',{method:'POST',body:photo,raw:true});path=data.path;uploaded=path;}
 let profile;
 try{profile=await request('/profile',{method:'POST',body:{name,style,avatar_path:path}});}
 catch(error){if(uploaded)await request('/account/avatar',{method:'DELETE',body:{path:uploaded}}).catch(()=>{});throw error;}
 if(previousPath&&previousPath!==path&&ownedAvatar(previousPath,userId))await request('/account/avatar',{method:'DELETE',body:{path:previousPath}}).catch(()=>{});
 return profile;
}
export const changePassword=({current,password})=>request('/auth/password',{method:'POST',body:{current,password}});
export const changeEmail=({password,email})=>request('/auth/email',{method:'POST',body:{password,email}});
export async function sendPasswordCode(){fail('Verifikasi memakai password saat ini.');}
export async function sendResetEmail(email){const {error}=await apiClient.auth.resetPasswordForEmail(email);if(error)throw error;}
