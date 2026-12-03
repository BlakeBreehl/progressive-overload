import type{SupabaseClient}from'@supabase/supabase-js';import type{Reading}from'./logic';import{historyRange,searchPattern,type HistoryFilters,type HistoryPage}from'../../lib/pagedHistory';export type WeighIn=Reading&{notes?:string}
export async function loadWeighIns(client:SupabaseClient,userId:string,filters:Pick<HistoryFilters,'start'|'end'|'period'>={}):Promise<WeighIn[]>{const readings:WeighIn[]=[];for(let offset=0;;offset+=500){let query=client.from('weigh_ins').select('id,measured_at,period,weight,weight_unit,notes').eq('user_id',userId);if(filters.start)query=query.gte('measured_at',new Date(`${filters.start}T00:00:00`).toISOString());if(filters.end)query=query.lte('measured_at',new Date(`${filters.end}T23:59:59.999`).toISOString());if(filters.period&&filters.period!=='both')query=query.eq('period',filters.period);const{data,error}=await query.order('measured_at',{ascending:false}).order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+499);if(error)throw error;readings.push(...(data??[]).map(x=>({id:x.id,measuredAt:x.measured_at,period:x.period,weight:Number(x.weight),unit:x.weight_unit,notes:x.notes??undefined})));if((data??[]).length<500)return readings;}}
export async function saveWeighIn(client:SupabaseClient,userId:string,row:Record<string,unknown>,id?:string){const query=id?client.from('weigh_ins').update({...row,user_id:userId}).eq('id',id).eq('user_id',userId):client.from('weigh_ins').insert({...row,user_id:userId});const{data,error}=await query.select('id').single();if(error)throw error;return data.id as string}
export async function deleteWeighIn(client:SupabaseClient,userId:string,id:string){const{error}=await client.from('weigh_ins').delete().eq('id',id).eq('user_id',userId);if(error)throw error}
export async function getWeightHistoryPage(client:SupabaseClient,userId:string,filters:HistoryFilters):Promise<HistoryPage<WeighIn>>{const range=historyRange(filters.page,filters.pageSize);let query=client.from('weigh_ins').select('id,measured_at,period,weight,weight_unit,notes',{count:'exact'}).eq('user_id',userId);if(filters.search?.trim())query=query.ilike('notes',searchPattern(filters.search));if(filters.period&&filters.period!=='both')query=query.eq('period',filters.period);if(filters.start)query=query.gte('measured_at',new Date(`${filters.start}T00:00:00`).toISOString());if(filters.end)query=query.lte('measured_at',new Date(`${filters.end}T23:59:59.999`).toISOString());const{data,error,count}=await query.order('measured_at',{ascending:false}).order('created_at',{ascending:false}).order('id',{ascending:false}).range(range.from,range.to);if(error)throw error;return{items:(data??[]).map(x=>({id:x.id,measuredAt:x.measured_at,period:x.period,weight:Number(x.weight),unit:x.weight_unit,notes:x.notes??undefined})),total:count??0}}

export async function loadWeighInsForLocalDate(client: SupabaseClient, userId: string, date: string): Promise<WeighIn[]> {
  const start = new Date(date + 'T00:00:00');
  const [year, month, day] = date.split('-').map(Number);
  const end = new Date(0);
  // Compute the next local midnight independently of any offset change at the start.
  end.setHours(0, 0, 0, 0);
  end.setFullYear(year, month - 1, day + 1);
  const readings: WeighIn[] = [];
  for (let offset = 0;; offset += 500) {
    const {data, error} = await client.from('weigh_ins')
      .select('id,measured_at,period,weight,weight_unit')
      .eq('user_id', userId)
      .gte('measured_at', start.toISOString()).lt('measured_at', end.toISOString())
      .order('measured_at', {ascending: false}).order('created_at', {ascending: false})
      .order('id', {ascending: false}).range(offset, offset + 499);
    if (error) throw error;
    readings.push(...(data ?? []).map(row => ({
      id: row.id, measuredAt: row.measured_at, period: row.period, weight: Number(row.weight), unit: row.weight_unit,
    })));
    if ((data ?? []).length < 500) return readings;
  }
}
