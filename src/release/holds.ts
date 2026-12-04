import {
    assertVersion,conflict,find,save,type Actor,type Hold,type State,
} from '../model.js';

export function suspend(state:State,id:string,expected:number,holdId:string,reason:string,actor:Actor,at:number) {
    const item=find(state.items,id,'item');
    assertVersion(item.revision,expected);
    if (['expected','returned'].includes(item.status)) {
        conflict('review_state','未入场或已退回的物件不可冻结');
    }
    const row:Hold={id:holdId,item:id,reason,openedBy:actor.id,openedAt:at};
    save(state.holds,holdId,row);
    item.revision+=1;
    return row;
}

export function clearHold(state:State,id:string,expected:number,resolution:string,at:number) {
    const hold=find(state.holds,id,'hold');
    const item=find(state.items,hold.item,'item');
    assertVersion(item.revision,expected);
    if (hold.resolvedAt!==undefined||hold.openedAt>at) {
        conflict('hold_closed','冻结已结束或关闭时间无效');
    }
    hold.resolvedAt=at;
    hold.resolution=resolution;
    item.revision+=1;
    return hold;
}
