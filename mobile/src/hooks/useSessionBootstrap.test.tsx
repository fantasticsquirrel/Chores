import {afterEach,describe,expect,it,jest} from "@jest/globals";
import {act,renderHook,waitFor} from "@testing-library/react-native";
import {apiClient} from "../api/client";

const mockWakeDisable=jest.fn<()=>Promise<void>>().mockResolvedValue();
jest.mock("../features/notifications/lib/unifiedWakeRuntime",()=>({
 loadUnifiedWakeRuntime:()=>({disable:mockWakeDisable}),
}));

import {useSessionBootstrap} from "./useSessionBootstrap";
const initial={csrf_token:"qa-csrf",user:{id:1,email:"qa@example.test",role:"PARENT_ADMIN" as const,household_id:1,child_id:null,is_active:true,is_household_owner:true}};
afterEach(()=>{jest.restoreAllMocks();mockWakeDisable.mockReset().mockResolvedValue();});
describe("session clearing",()=>{
 it("dispatches logout immediately without leaving wake cleanup for a newer account",async()=>{
  jest.spyOn(apiClient,"getCurrentSession").mockResolvedValue(initial);
  mockWakeDisable.mockReturnValue(new Promise<void>(()=>undefined));
  const logout=jest.spyOn(apiClient,"logout").mockResolvedValue();
  const newer={...initial,user:{...initial.user,id:2}};jest.spyOn(apiClient,"login").mockResolvedValue(newer);
  const deleteDirectWake=jest.spyOn(apiClient,"deleteDirectWake").mockResolvedValue();
  const loadModules=jest.fn<()=>Promise<[]>>().mockResolvedValue([]);const setModules=jest.fn();
  const {result}=renderHook(()=>useSessionBootstrap({loadModules,setModules}));await waitFor(()=>expect(result.current.bootstrapping).toBe(false));
  let signOut!:Promise<void>;act(()=>{signOut=result.current.handleLogout();});
  expect(logout).toHaveBeenCalledTimes(1);
  await act(async()=>{await signOut;await result.current.handleParentLogin({email:'next@example.test',password:'fixture'});});
  expect(result.current.session?.user.id).toBe(2);expect(logout).toHaveBeenCalledTimes(1);expect(deleteDirectWake).not.toHaveBeenCalled();
 });
 it('does not let an older logout clear a newer authenticated session',async()=>{
  jest.spyOn(apiClient,'getCurrentSession').mockResolvedValue(initial);
  let release!:()=>void;const pending=new Promise<void>(resolve=>{release=resolve;});
  jest.spyOn(apiClient,'logout').mockReturnValue(pending);
  const newer={...initial,user:{...initial.user,id:2}};jest.spyOn(apiClient,'login').mockResolvedValue(newer);
  const loadModules=jest.fn<()=>Promise<[]>>().mockResolvedValue([]);const setModules=jest.fn();
  const {result}=renderHook(()=>useSessionBootstrap({loadModules,setModules}));await waitFor(()=>expect(result.current.bootstrapping).toBe(false));
  let logout!:Promise<void>;act(()=>{logout=result.current.handleLogout();});
  await act(async()=>{await result.current.handleParentLogin({email:'next@example.test',password:'fixture'});});
  await act(async()=>{release();await logout;});expect(result.current.session?.user.id).toBe(2);
 });
 it('discards older bootstrap identity after a newer sign-in',async()=>{
  let release!:(value:typeof initial)=>void;const pending=new Promise<typeof initial>(resolve=>{release=resolve;});
  jest.spyOn(apiClient,'getCurrentSession').mockReturnValue(pending);
  jest.spyOn(apiClient,'login').mockResolvedValue({...initial,user:{...initial.user,id:2}});
  const loadModules=jest.fn<()=>Promise<[]>>().mockResolvedValue([]);const setModules=jest.fn();
  const {result}=renderHook(()=>useSessionBootstrap({loadModules,setModules}));
  await act(async()=>{await result.current.handleParentLogin({email:'next@example.test',password:'fixture'});});
  await act(async()=>{release(initial);await pending;});expect(result.current.session?.user.id).toBe(2);
 });
 it("clears session, module cache and current tab immediately after credential revocation",async()=>{
  jest.spyOn(apiClient,"getCurrentSession").mockResolvedValue(initial);
  const loadModules=jest.fn<()=>Promise<[]>>().mockResolvedValue([]); const setModules=jest.fn();
  const {result}=renderHook(()=>useSessionBootstrap({loadModules,setModules}));
  await waitFor(()=>expect(result.current.bootstrapping).toBe(false));
  act(()=>result.current.setActiveTab("account"));
  act(()=>result.current.clearSession("Password changed. Sign in again."));
  expect(result.current.session).toBeNull(); expect(result.current.activeTab).toBe("home");
  expect(result.current.bootstrapError).toBe("Password changed. Sign in again."); expect(setModules).toHaveBeenLastCalledWith([]);
 });
 it("clears local session even if server logout fails",async()=>{
  jest.spyOn(apiClient,"getCurrentSession").mockResolvedValue(initial);
  jest.spyOn(apiClient,"logout").mockRejectedValue(new Error("offline"));
  const loadModules=jest.fn<()=>Promise<[]>>().mockResolvedValue([]); const setModules=jest.fn();
  const {result}=renderHook(()=>useSessionBootstrap({loadModules,setModules}));
  await waitFor(()=>expect(result.current.bootstrapping).toBe(false));
  await act(async()=>{await expect(result.current.handleLogout()).rejects.toThrow("offline");});
  expect(result.current.session).toBeNull(); expect(setModules).toHaveBeenLastCalledWith([]);
 });
});
