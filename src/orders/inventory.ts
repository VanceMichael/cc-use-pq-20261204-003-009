import {
    compare,conflict,distinct,find,save,
    type Actor,type InventoryCheck,type Photo,type State,
} from '../model.js';
import { usablePhotos } from './intake.js';
import { suspend } from '../release/holds.js';

function currentSeals(state:State) {
    return Object.values(state.items).filter(row=>row.custodian==='desk'&&row.intake)
        .map(row=>({seal:row.intake!.seal,id:row.definition.id,revision:row.revision}))
        .sort((a,b)=>compare(a.seal,b.seal));
}

interface Scan {
    seal:string;
    photos:Photo[];
}

export function snapshotInventory(state:State) {
    return {stock:currentSeals(state)};
}

export function checkInventory(state:State,id:string,expected:{seal:string;revision:number}[],scans:Scan[],
    suspendMissing:boolean,actor:Actor,at:number) {
    distinct(expected.map(row=>row.seal),'duplicate_expected','同一个封条不能重复期待');
    distinct(scans.map(row=>row.seal),'duplicate_scan','实际盘点封条重复');
    const current=currentSeals(state);
    const submitted=[...expected].sort((a,b)=>compare(a.seal,b.seal));
    if (current.length!==submitted.length ||
        current.some((row,i)=>row.seal!==submitted[i].seal||row.revision!==submitted[i].revision)) {
        conflict('stale_inventory','柜台实物库存或版本已有变化，须用当前清单盘点');
    }
    const read=new Set(scans.map(scan=>scan.seal));
    const absent=current.filter(row=>!read.has(row.seal));
    const stock=new Set(current.map(row=>row.seal));
    const unexpected=scans.filter(scan=>!stock.has(scan.seal)).map(scan=>scan.seal).sort(compare);
    const indexed=scans.map(scan=>{
        usablePhotos(scan.photos,1);
        const item=Object.hasOwn(state.seals,scan.seal)?state.seals[scan.seal]:undefined;
        return {...scan,item};
    });
    const marked:string[]=[];
    if (suspendMissing) {
        for (const [i,row] of absent.entries()) {
            // Number-based incident keys stay under the public ID limit.
            const holdId='inv-'+id.slice(0,38)+'-'+at+'-'+i;
            suspend(state,row.id,row.revision,holdId,'实物盘点未读到封条 '+row.seal,actor,at);
            marked.push(holdId);
        }
    }
    const check:InventoryCheck={id,at,by:actor.id,expected:current.map(row=>row.seal),scans:indexed,
        missing:absent.map(row=>row.seal),unexpected,marked};
    return save(state.inventory,id,check);
}

export function inventoryHistory(state:State,id:string) {
    const record=find(state.inventory,id,'inventory');
    return {...record,activeHolds:record.marked.map(key=>find(state.holds,key,'hold'))
        .filter(hold=>hold.resolvedAt===undefined).map(hold=>({id:hold.id,item:hold.item,reason:hold.reason}))};
}
