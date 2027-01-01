#include <napi/native_api.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum Op { VERSION=1, STATUS, START, STOP };
typedef struct {
    napi_deferred deferred;
    napi_async_work work;
    unsigned op;
    size_t size;
    char result[512];
    int success;
    char config[];
} Job;

extern int zvmesh_run(unsigned op, const char *config, size_t size, char *out, size_t capacity);

static void erase(Job *j) {
    volatile char *s = j->config;
    for (size_t i = 0; i < j->size; ++i) s[i]=0;
}
static void execute(napi_env env, void *data) {
    Job *j=data;
    j->success=zvmesh_run(j->op,j->config,j->size,j->result,sizeof j->result);
    erase(j);
}
static void complete(napi_env env, napi_status status, void *data) {
    Job *j=data;
    napi_value value;
    const char *text=status==napi_ok && j->result[0] ? j->result : "WORK_FAILED";
    napi_create_string_utf8(env,text,NAPI_AUTO_LENGTH,&value);
    if (status==napi_ok && j->success) napi_resolve_deferred(env,j->deferred,value);
    else {
        napi_value error;
        napi_create_error(env,NULL,value,&error);
        napi_reject_deferred(env,j->deferred,error);
    }
    if(j->work) napi_delete_async_work(env,j->work);
    erase(j);
    free(j);
}
static napi_value dispatch(napi_env env, napi_callback_info info) {
    size_t argc=1,len=0;
    napi_value arg,promise,name;
    void *data=NULL;
    if(napi_get_cb_info(env,info,&argc,&arg,NULL,&data)!=napi_ok) return NULL;
    unsigned op=(unsigned)(uintptr_t)data;
    if (op==START && (argc!=1 || napi_get_value_string_utf8(env,arg,NULL,0,&len)!=napi_ok || len>65536)) len=0;
    Job *j=calloc(1,sizeof *j+len+1);
    if(!j){napi_throw_error(env,NULL,"NO_MEMORY");return NULL;}
    j->op=op;
    if(napi_create_promise(env,&j->deferred,&promise)!=napi_ok){free(j);return NULL;}
    if((len && napi_get_value_string_utf8(env,arg,j->config,len+1,&j->size)!=napi_ok) ||
       napi_create_string_utf8(env,"ZViewerMesh",NAPI_AUTO_LENGTH,&name)!=napi_ok ||
       napi_create_async_work(env,NULL,name,execute,complete,j,&j->work)!=napi_ok ||
       napi_queue_async_work(env,j->work)!=napi_ok) complete(env,napi_generic_failure,j);
    return promise;
}
static napi_value init(napi_env env,napi_value exports) {
    const char *names[]={"version","status","start","stop"};
    for(uintptr_t i=0;i<4;i++){
        napi_value f;
        if(napi_create_function(env,names[i],NAPI_AUTO_LENGTH,dispatch,(void*)(i+1),&f)!=napi_ok ||
           napi_set_named_property(env,exports,names[i],f)!=napi_ok) return NULL;
    }
    return exports;
}
static napi_module mod={.nm_version=1,.nm_register_func=init,.nm_modname="zvmesh"};
__attribute__((constructor)) static void register_mesh(void){napi_module_register(&mod);}
